// The WMS on AWS, paid by use: AWS Lambda (function URL), the SQLite database on EFS, files and
// backups in S3. Nothing runs, and almost nothing is billed, while nobody uses it. See README.md.
//
//   node deploy/aws-lambda/deploy.mjs              create what is missing, upload this version
//   node deploy/aws-lambda/deploy.mjs task <name>  demo-seed | demo-remove | migrate | backup | net
//
// Needs the AWS CLI and a key in the environment (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY). Every
// resource is named fully-wms*; the ids land in config.json next to this file (no secrets in it).
// The function keeps its ENCRYPTION_KEY across deploys: it is made once and never replaced.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '../..');
const CONFIG = join(HERE, 'config.json');
const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'eu-central-1';
const NAME = 'fully-wms';
const RUNTIME = 'nodejs22.x';
const TAGS = [{ Key: 'project', Value: NAME }];
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const conf = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8')) : {};
// Saved: plain ids and the address. ARNs (with the account number) are worked out again on every run.
const KEEP = ['bucket', 'vpc', 'subnets', 'sgLambda', 'sgEfs', 'efs', 'url'];
const save = () => writeFileSync(CONFIG, `${JSON.stringify(Object.fromEntries(KEEP.filter((k) => conf[k]).map((k) => [k, conf[k]])), null, 2)}\n`);

// aws(service, command, { --flag: value }) -> parsed JSON (null when the command prints nothing)
function aws(service, command, args = {}, { quiet = false } = {}) {
  const argv = [service, command, '--region', REGION, '--output', 'json'];
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null || v === false) continue;
    argv.push(`--${k}`);
    if (v !== true) argv.push(typeof v === 'string' ? v : JSON.stringify(v));
  }
  try {
    const out = execFileSync('aws', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
    return out.trim() ? JSON.parse(out) : null;
  } catch (err) {
    const msg = String(err.stderr || err.message).trim();
    if (!quiet) log(`  aws ${service} ${command}: ${msg}`);
    const e = new Error(msg);
    e.aws = msg;
    throw e;
  }
}
const tryAws = (...a) => { try { return aws(a[0], a[1], a[2], { quiet: true }); } catch { return null; } };
const tagSpec = (type) => [{ ResourceType: type, Tags: [...TAGS, { Key: 'Name', Value: NAME }] }];
async function retry(what, fn, { tries = 20, ms = 5000, when = () => true } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (err) {
      if (i >= tries || !when(err)) throw err;
      log(`  ${what}: várok (${i}/${tries})...`);
      await sleep(ms);
    }
  }
}

/* ------------------------------------------------------------ S3: files and backups */
function bucket() {
  if (conf.bucket && tryAws('s3api', 'head-bucket', { bucket: conf.bucket }) !== null) return conf.bucket;
  conf.bucket = conf.bucket || `${NAME}-${randomBytes(4).toString('hex')}`;
  log(`Tárhely (S3): ${conf.bucket}`);
  aws('s3api', 'create-bucket', { bucket: conf.bucket, 'create-bucket-configuration': { LocationConstraint: REGION } });
  aws('s3api', 'put-public-access-block', {
    bucket: conf.bucket,
    'public-access-block-configuration': { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true },
  });
  aws('s3api', 'put-bucket-tagging', { bucket: conf.bucket, tagging: { TagSet: TAGS } });
  save();
  return conf.bucket;
}

/* ------------------------------------------------------------ network: IPv6 out, no NAT */
// A VPC of its own: two subnets with IPv4 (inside only) and IPv6; IPv6 reaches the internet
// through an egress-only gateway (free), S3 through a gateway endpoint (free). No NAT gateway:
// that would cost by the hour. Outbound calls to IPv4-only hosts go through the egress function.
async function network() {
  const found = tryAws('ec2', 'describe-vpcs', { filters: [{ Name: 'tag:Name', Values: [NAME] }] });
  let vpc = found && found.Vpcs[0];
  if (!vpc) {
    log('Hálózat (VPC)...');
    vpc = aws('ec2', 'create-vpc', { 'cidr-block': '10.42.0.0/16', 'amazon-provided-ipv6-cidr-block': true, 'tag-specifications': tagSpec('vpc') }).Vpc;
    aws('ec2', 'modify-vpc-attribute', { 'vpc-id': vpc.VpcId, 'enable-dns-hostnames': '{"Value":true}' });
  }
  const v6 = await retry('IPv6 tartomány', () => {
    const v = aws('ec2', 'describe-vpcs', { 'vpc-ids': [vpc.VpcId] }).Vpcs[0];
    const a = (v.Ipv6CidrBlockAssociationSet || []).find((x) => x.Ipv6CidrBlockState.State === 'associated');
    if (!a) throw new Error('not yet');
    return a.Ipv6CidrBlock;
  });
  conf.vpc = vpc.VpcId;

  // subnets: 10.42.1.0/24 and 10.42.2.0/24, the first two /64s of the VPC's /56
  const azs = [`${REGION}a`, `${REGION}b`];
  const subnets = aws('ec2', 'describe-subnets', { filters: [{ Name: 'vpc-id', Values: [vpc.VpcId] }] }).Subnets;
  conf.subnets = [];
  for (const [i, az] of azs.entries()) {
    let s = subnets.find((x) => x.AvailabilityZone === az);
    if (!s) {
      const [head] = v6.split('::');
      const parts = head.split(':');
      while (parts.length < 4) parts.push('0');
      parts[3] = (parseInt(parts[3], 16) + i).toString(16);
      s = aws('ec2', 'create-subnet', {
        'vpc-id': vpc.VpcId, 'cidr-block': `10.42.${i + 1}.0/24`, 'ipv6-cidr-block': `${parts.join(':')}::/64`, 'availability-zone': az, 'tag-specifications': tagSpec('subnet'),
      }).Subnet;
      aws('ec2', 'modify-subnet-attribute', { 'subnet-id': s.SubnetId, 'assign-ipv6-address-on-creation': true });
    }
    conf.subnets.push(s.SubnetId);
  }

  let eigw = (tryAws('ec2', 'describe-egress-only-internet-gateways', { filters: [{ Name: 'tag:Name', Values: [NAME] }] }) || { EgressOnlyInternetGateways: [] })
    .EgressOnlyInternetGateways.find((g) => g.Attachments.some((a) => a.VpcId === vpc.VpcId));
  if (!eigw) eigw = aws('ec2', 'create-egress-only-internet-gateway', { 'vpc-id': vpc.VpcId, 'tag-specifications': tagSpec('egress-only-internet-gateway') }).EgressOnlyInternetGateway;
  const rt = aws('ec2', 'describe-route-tables', { filters: [{ Name: 'vpc-id', Values: [vpc.VpcId] }, { Name: 'association.main', Values: ['true'] }] }).RouteTables[0];
  if (!rt.Routes.some((r) => r.DestinationIpv6CidrBlock === '::/0')) {
    aws('ec2', 'create-route', { 'route-table-id': rt.RouteTableId, 'destination-ipv6-cidr-block': '::/0', 'egress-only-internet-gateway-id': eigw.EgressOnlyInternetGatewayId });
  }
  const eps = aws('ec2', 'describe-vpc-endpoints', { filters: [{ Name: 'vpc-id', Values: [vpc.VpcId] }, { Name: 'service-name', Values: [`com.amazonaws.${REGION}.s3`] }] }).VpcEndpoints;
  if (!eps.length) {
    aws('ec2', 'create-vpc-endpoint', { 'vpc-id': vpc.VpcId, 'vpc-endpoint-type': 'Gateway', 'service-name': `com.amazonaws.${REGION}.s3`, 'route-table-ids': [rt.RouteTableId] });
  }

  const sg = (name, desc) => {
    const g = aws('ec2', 'describe-security-groups', { filters: [{ Name: 'vpc-id', Values: [vpc.VpcId] }, { Name: 'group-name', Values: [name] }] }).SecurityGroups[0];
    return g ? g.GroupId : aws('ec2', 'create-security-group', { 'group-name': name, description: desc, 'vpc-id': vpc.VpcId, 'tag-specifications': tagSpec('security-group') }).GroupId;
  };
  conf.sgLambda = sg(`${NAME}-lambda`, 'Fully WMS Lambda: outbound only');
  conf.sgEfs = sg(`${NAME}-efs`, 'Fully WMS EFS: NFS from the Lambda only');
  tryAws('ec2', 'authorize-security-group-egress', { 'group-id': conf.sgLambda, 'ip-permissions': [{ IpProtocol: '-1', Ipv6Ranges: [{ CidrIpv6: '::/0' }] }] });
  tryAws('ec2', 'authorize-security-group-ingress', { 'group-id': conf.sgEfs, 'ip-permissions': [{ IpProtocol: 'tcp', FromPort: 2049, ToPort: 2049, UserIdGroupPairs: [{ GroupId: conf.sgLambda }] }] });
  save();
}

/* ------------------------------------------------------------ EFS: the database file */
async function efs() {
  let fs = (aws('efs', 'describe-file-systems', { 'creation-token': NAME }).FileSystems || [])[0];
  if (!fs) {
    log('Adatbázis-tárhely (EFS)...');
    fs = aws('efs', 'create-file-system', {
      'creation-token': NAME, encrypted: true, 'performance-mode': 'generalPurpose', 'throughput-mode': 'elastic', 'no-backup': true, tags: [...TAGS, { Key: 'Name', Value: NAME }],
    });
  }
  conf.efs = fs.FileSystemId;
  await retry('EFS', () => { if (aws('efs', 'describe-file-systems', { 'file-system-id': conf.efs }).FileSystems[0].LifeCycleState !== 'available') throw new Error('not yet'); });
  const mts = aws('efs', 'describe-mount-targets', { 'file-system-id': conf.efs }).MountTargets;
  for (const subnet of conf.subnets) {
    if (!mts.some((m) => m.SubnetId === subnet)) aws('efs', 'create-mount-target', { 'file-system-id': conf.efs, 'subnet-id': subnet, 'security-groups': [conf.sgEfs] });
  }
  await retry('EFS csatlakozási pontok', () => {
    const all = aws('efs', 'describe-mount-targets', { 'file-system-id': conf.efs }).MountTargets;
    if (all.length < conf.subnets.length || all.some((m) => m.LifeCycleState !== 'available')) throw new Error('not yet');
  }, { tries: 40 });
  let ap = aws('efs', 'describe-access-points', { 'file-system-id': conf.efs }).AccessPoints[0];
  if (!ap) {
    ap = aws('efs', 'create-access-point', {
      'file-system-id': conf.efs, 'posix-user': { Uid: 1000, Gid: 1000 },
      'root-directory': { Path: `/${NAME}`, CreationInfo: { OwnerUid: 1000, OwnerGid: 1000, Permissions: '750' } }, tags: TAGS,
    });
  }
  conf.accessPoint = ap.AccessPointArn;
  await retry('EFS hozzáférési pont', () => { if (aws('efs', 'describe-access-points', { 'access-point-id': ap.AccessPointId }).AccessPoints[0].LifeCycleState !== 'available') throw new Error('not yet'); });
  save();
}

/* ------------------------------------------------------------ roles */
const trust = { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] };
function role(name, managed, inline) {
  let r = tryAws('iam', 'get-role', { 'role-name': name });
  if (!r) r = aws('iam', 'create-role', { 'role-name': name, 'assume-role-policy-document': trust, tags: TAGS });
  aws('iam', 'attach-role-policy', { 'role-name': name, 'policy-arn': `arn:aws:iam::aws:policy/service-role/${managed}` });
  if (inline) aws('iam', 'put-role-policy', { 'role-name': name, 'policy-name': `${NAME}-access`, 'policy-document': inline });
  return r.Role.Arn;
}
function roles(account) {
  conf.egressRole = role(`${NAME}-egress`, 'AWSLambdaBasicExecutionRole');
  conf.appRole = role(`${NAME}-app`, 'AWSLambdaVPCAccessExecutionRole', {
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: `arn:aws:s3:::${conf.bucket}/*` },
      { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: `arn:aws:s3:::${conf.bucket}` },
      { Effect: 'Allow', Action: ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite'], Resource: `arn:aws:elasticfilesystem:${REGION}:${account}:file-system/${conf.efs}` },
      { Effect: 'Allow', Action: ['lambda:InvokeFunction'], Resource: `arn:aws:lambda:${REGION}:${account}:function:${NAME}-egress` },
    ],
  });
  save();
}

/* ------------------------------------------------------------ the functions */
function zipOf(files, cwd) {
  const dir = mkdtempSync(join(tmpdir(), 'fully-wms-'));
  const zip = join(dir, 'code.zip');
  execFileSync('zip', ['-qr', zip, ...files], { cwd });
  return { zip, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const roleNotReady = (err) => /cannot be assumed|role defined for the function|permissions to call|not authorized to perform|EFS/i.test(err.aws || err.message);
const waitFn = (name) => retry(`${name} frissítése`, () => {
  const c = aws('lambda', 'get-function-configuration', { 'function-name': name });
  if (c.State === 'Pending' || c.LastUpdateStatus === 'InProgress') throw new Error('not yet');
  if (c.State === 'Failed' || c.LastUpdateStatus === 'Failed') throw Object.assign(new Error(c.StateReason || c.LastUpdateStatusReason), { fatal: true });
  return c;
}, { tries: 90, ms: 5000, when: (e) => !e.fatal });

async function fn(name, { zip, handler, role: roleArn, memory, timeout, env, vpc, efsArn }) {
  const exists = tryAws('lambda', 'get-function-configuration', { 'function-name': name });
  const settings = {
    'function-name': name, runtime: RUNTIME, handler, role: roleArn, 'memory-size': String(memory), timeout: String(timeout),
    environment: env ? { Variables: env } : undefined,
    'vpc-config': vpc ? { SubnetIds: conf.subnets, SecurityGroupIds: [conf.sgLambda], Ipv6AllowedForDualStack: true } : undefined,
    'file-system-configs': efsArn ? [{ Arn: efsArn, LocalMountPath: '/mnt/data' }] : undefined,
  };
  if (!exists) {
    log(`Függvény: ${name}...`);
    await retry('a jogosultságok még terjednek', () => aws('lambda', 'create-function', {
      ...settings, architectures: ['arm64'], 'zip-file': `fileb://${zip}`, tags: { project: NAME },
    }, { quiet: true }), { tries: 12, ms: 10000, when: roleNotReady });
  } else {
    await waitFn(name);
    aws('lambda', 'update-function-code', { 'function-name': name, 'zip-file': `fileb://${zip}` });
    await waitFn(name);
    await retry('beállítások', () => aws('lambda', 'update-function-configuration', settings, { quiet: true }), { tries: 12, ms: 10000, when: roleNotReady });
  }
  const c = await waitFn(name);
  const group = `/aws/lambda/${name}`;
  tryAws('logs', 'create-log-group', { 'log-group-name': group });
  aws('logs', 'put-retention-policy', { 'log-group-name': group, 'retention-in-days': '14' });
  return c;
}

/* ------------------------------------------------------------ deploy */
async function deploy() {
  const account = aws('sts', 'get-caller-identity').Account;
  bucket();
  await network();
  await efs();
  roles(account);

  const egDir = mkdtempSync(join(tmpdir(), 'fully-wms-egress-'));
  writeFileSync(join(egDir, 'index.mjs'), readFileSync(join(HERE, 'egress.mjs')));
  const eg = zipOf(['index.mjs'], egDir);
  await fn(`${NAME}-egress`, { zip: eg.zip, handler: 'index.handler', role: conf.egressRole, memory: 256, timeout: 30 });
  eg.done();
  rmSync(egDir, { recursive: true, force: true });

  log('Az alkalmazás csomagja...');
  execFileSync('node', ['build.mjs'], { cwd: APP, stdio: 'ignore' });
  const app = zipOf(['package.json', 'server', 'worker', 'migrations', 'dist'], APP);
  const current = tryAws('lambda', 'get-function-configuration', { 'function-name': NAME });
  const old = (current && current.Environment && current.Environment.Variables) || {};
  const env = {
    DB_PATH: '/mnt/data/app.sqlite', SQLITE_JOURNAL_MODE: 'DELETE', S3_BUCKET: conf.bucket, S3_REGION: REGION,
    EGRESS_FUNCTION: `${NAME}-egress`, NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
    // made once, then kept: a new ENCRYPTION_KEY would make the stored courier and webshop passwords unreadable
    ENCRYPTION_KEY: old.ENCRYPTION_KEY || randomBytes(32).toString('base64'),
    SETUP_TOKEN: old.SETUP_TOKEN || randomBytes(12).toString('hex'),
  };
  const c = await fn(NAME, { zip: app.zip, handler: 'server/lambda.handler', role: conf.appRole, memory: 1024, timeout: 60, env, vpc: true, efsArn: conf.accessPoint });
  app.done();
  conf.function = c.FunctionArn;

  // the public address: a function URL with response streaming
  let url = tryAws('lambda', 'get-function-url-config', { 'function-name': NAME });
  if (!url) {
    url = aws('lambda', 'create-function-url-config', { 'function-name': NAME, 'auth-type': 'NONE', 'invoke-mode': 'RESPONSE_STREAM' });
    aws('lambda', 'add-permission', { 'function-name': NAME, 'statement-id': 'public-url', action: 'lambda:InvokeFunctionUrl', principal: '*', 'function-url-auth-type': 'NONE' });
    tryAws('lambda', 'add-permission', { 'function-name': NAME, 'statement-id': 'public-url-invoke', action: 'lambda:InvokeFunction', principal: '*', 'invoked-via-function-url': true });
  }
  conf.url = url.FunctionUrl.replace(/\/$/, '');

  // scheduled jobs: EventBridge rules (free) call the function
  for (const [rule, expr, input] of [
    [`${NAME}-webshops`, 'cron(0/10 * * * ? *)', { cron: '*/10 * * * *' }],
    [`${NAME}-hourly`, 'cron(5 * * * ? *)', { cron: '5 * * * *' }],
    [`${NAME}-backup`, 'cron(15 * * * ? *)', { job: 'backup' }],
  ]) {
    const r = aws('events', 'put-rule', { name: rule, 'schedule-expression': expr, state: 'ENABLED', tags: TAGS });
    aws('events', 'put-targets', { rule, targets: [{ Id: 'app', Arn: conf.function, Input: JSON.stringify(input) }] });
    tryAws('lambda', 'add-permission', { 'function-name': NAME, 'statement-id': rule, action: 'lambda:InvokeFunction', principal: 'events.amazonaws.com', 'source-arn': r.RuleArn });
  }
  save();
  log(`\nKész: ${conf.url}`);
  if (!old.SETUP_TOKEN) log(`Telepítési kód (az első adminisztrátorhoz, egyszer használható): ${env.SETUP_TOKEN}`);
}

async function task(name) {
  const dir = mkdtempSync(join(tmpdir(), 'fully-wms-'));
  const out = join(dir, 'out.json');
  const payload = name === 'backup' ? { job: 'backup' } : { task: name };
  const v2 = execFileSync('aws', ['--version'], { encoding: 'utf8' }).startsWith('aws-cli/2'); // v2 reads --payload as base64 unless told otherwise
  execFileSync('aws', ['lambda', 'invoke', '--region', REGION, '--function-name', NAME, ...(v2 ? ['--cli-binary-format', 'raw-in-base64-out'] : []),
    '--cli-read-timeout', '0', '--payload', JSON.stringify(payload), out], { stdio: ['ignore', 'ignore', 'inherit'] });
  log(readFileSync(out, 'utf8'));
  rmSync(dir, { recursive: true, force: true });
}

const [cmd, arg] = process.argv.slice(2);
(cmd === 'task' ? task(arg) : deploy()).catch((err) => { console.error(`Hiba: ${err.message}`); process.exitCode = 1; });
