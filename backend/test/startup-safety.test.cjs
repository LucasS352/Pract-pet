// Read-only regression checks. Never execute entrypoint.sh or connect to databases.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const forbidden = /prisma\s+(?:db\s+push|migrate)|prisma:heart:setup|sync-tenants|accept-data-loss/i;

test('backend entrypoint preserves populated Heart and tenant schemas', () => {
  const source = fs.readFileSync(path.join(root, 'entrypoint.sh'), 'utf8');
  assert.doesNotMatch(source, forbidden);
  assert.match(source, /exec node dist\/main/);
  assert.match(source, /BOOTSTRAP_EMPTY_HEART[\s\S]*?node \/app\/scripts\/bootstrap-heart\.cjs/);
  const bootstrap = fs.readFileSync(path.join(root, 'scripts/bootstrap-heart.cjs'), 'utf8');
  assert.match(bootstrap, /INFORMATION_SCHEMA\.TABLES WHERE TABLE_SCHEMA = \?/);
  assert.match(bootstrap, /--schema=prisma\/heart\.schema\.prisma/);
  assert.doesNotMatch(bootstrap, /DATABASE_URL_TENANT|accept-data-loss|force-reset|sync-tenants/);
  const guard = bootstrap.match(/if \(tableCount > 0\) \{[\s\S]*?return;\s*\}/);
  assert.ok(guard && guard.index < bootstrap.indexOf("spawnSync('npx'"));
});

test('Docker build generates clients but never pushes schema', () => {
  const source = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.doesNotMatch(source, forbidden);
  assert.match(source, /prisma generate --schema=prisma\/schema\.prisma/);
  assert.match(source, /ENTRYPOINT \["\.\/entrypoint\.sh"\]/);
});

test('automatic npm lifecycle and start scripts never update schema', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const [name, command] of Object.entries(scripts)) {
    if (/^(?:preinstall|install|postinstall|prepare|prepublish|prepublishOnly|prebuild|build|postbuild|prestart|start(?::.*)?|poststart)$/.test(name)) {
      assert.doesNotMatch(command, forbidden, `Unsafe automatic script: ${name}`);
    }
  }
});
