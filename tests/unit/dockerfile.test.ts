import fs from 'node:fs';

describe('MCP production image base layer', () => {
  const dockerfile = fs.readFileSync('Dockerfile', 'utf8');
  const nodeBase = dockerfile.slice(dockerfile.indexOf('AS node-base'), dockerfile.indexOf('AS npm-base'));
  const runtimeStage = dockerfile.slice(dockerfile.indexOf('AS runtime'));

  it('applies Alpine security updates before installing the pinned OpenSSL packages', () => {
    const upgradeStep = nodeBase.indexOf('apk upgrade --no-cache');
    const installStep = nodeBase.indexOf('apk add --no-cache');
    expect(upgradeStep).toBeGreaterThan(-1);
    expect(installStep).toBeGreaterThan(upgradeStep);
  });

  it('requires the patched BusyBox and SQLite packages in the shared Node layer', () => {
    expect(nodeBase).toContain("'busybox>=1.37.0-r34'");
    expect(nodeBase).toContain("'sqlite-libs>=3.54.1-r1'");
  });

  it('uses the updated base and copies production dependencies without npm in the runtime', () => {
    expect(dockerfile).toContain('FROM node-base AS runtime');
    expect(dockerfile).toContain('FROM npm-base AS production-dependencies\nRUN npm ci --omit=dev');
    expect(runtimeStage).toContain('COPY --from=production-dependencies /app/node_modules ./node_modules');
    expect(runtimeStage).not.toMatch(/\b(npm|apk)\s+(ci|add|upgrade)\b/);
  });

  it('installs tracked OpenSSL packages and verifies the actual Node linkage and version', () => {
    expect(nodeBase).toContain('libcrypto3=3.5.10-r0');
    expect(nodeBase).toContain('libssl3=3.5.10-r0');
    expect(nodeBase).toContain('process.config.variables.node_shared_openssl, true');
    expect(nodeBase).toContain('process.versions.openssl, "3.5.10"');
  });
});
