import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readDeploymentConfig } from './read-deployment-config.mjs';
import { planDeploymentConfigMigration } from './migrate-deployment-config.mjs';
import { parseEnvPathSettings } from './read-env-file.mjs';
import { inspectLegacyDataTree, copyAndVerifyLegacyData } from './copy-legacy-data.mjs';
import { switchDeploymentStorage, restoreDeploymentStorage } from './switch-deployment-storage.mjs';
import { createSystemdMigrationController } from './systemd-migration.mjs';

const DEFAULT_CONFIG = '/etc/entry/entry.json';
const DEFAULT_DESTINATION = '/var/lib/entry';
const CONFIRMATION_PHRASE = 'MOVE-ENTRY-DATA';

/**
 * Inspect a legacy system-wide installation without changing the service,
 * source tree, destination, or configuration.
 */
export function planLegacyDataMigration({
  configFile = DEFAULT_CONFIG,
  destinationDirectory = DEFAULT_DESTINATION,
  requireRootOwner = true,
  dependencies = {},
} = {}) {
  assertRootIfRequired(requireRootOwner);
  const configPath = validateAbsolutePath(configFile, 'Deployment config file');
  const destination = validateAbsolutePath(destinationDirectory, 'Destination data directory');
  const readConfig = dependencies.readConfig ?? readDeploymentConfig;
  const inspectTree = dependencies.inspectTree ?? inspectLegacyDataTree;
  const resolveIdentity = dependencies.resolveIdentity ?? resolveServiceIdentity;
  const config = validateCurrentDeploymentConfig(readConfig(configPath, { requireRootOwner }));
  const source = path.join(config.installation.root, 'src', 'data');

  if (config.installation.mode !== 'system' || config.service.manager !== 'systemd') {
    throw new Error('Legacy data migration requires a system-wide Linux/systemd deployment');
  }
  if (config.storage.dataDirectory !== source) {
    throw new Error('Configured storage is not the legacy <installation.root>/src/data path; refusing to infer or migrate an explicit external data directory');
  }
  if (destination === source || isWithin(config.installation.root, destination)
      || isWithin(destination, config.installation.root)) {
    throw new Error('Destination must be a separate directory outside the installation tree');
  }

  const identity = resolveIdentity(config);
  const environmentText = readProtectedEnvironmentFile(
    config.storage.environmentFile,
    identity.gid,
    requireRootOwner,
  );
  const runtimePaths = parseEnvPathSettings(environmentText);
  assertRuntimePathsMatchConfig(runtimePaths, config);

  const manifest = inspectTree({
    installRoot: config.installation.root,
    sourceDirectory: source,
    destinationDirectory: destination,
  });
  return Object.freeze({
    configFile: configPath,
    config,
    installationRoot: config.installation.root,
    sourceDirectory: source,
    destinationDirectory: destination,
    environmentFile: config.storage.environmentFile,
    serviceUser: config.service.user,
    serviceGroup: config.service.group,
    uid: identity.uid,
    gid: identity.gid,
    manifest: manifest.entries,
    fileCount: manifest.fileCount,
    directoryCount: manifest.directoryCount,
    totalBytes: manifest.totalBytes,
  });
}

/**
 * Execute the complete migration only after explicit --apply confirmation.
 * On failure, configuration and unit are restored before any attempt to
 * restart the old service. The legacy source and any copied destination are
 * retained for operator recovery; neither is automatically deleted.
 */
export async function migrateLegacyData({
  configFile = DEFAULT_CONFIG,
  destinationDirectory = DEFAULT_DESTINATION,
  apply = false,
  confirmation,
  requireRootOwner = true,
  dependencies = {},
} = {}) {
  const plan = planLegacyDataMigration({
    configFile,
    destinationDirectory,
    requireRootOwner,
    dependencies,
  });
  if (!apply) return { applied: false, plan: publicPlan(plan) };
  if (confirmation !== CONFIRMATION_PHRASE) {
    throw new Error('Applying migration requires --apply and --confirm ' + CONFIRMATION_PHRASE);
  }
  assertRootIfRequired(requireRootOwner);

  const readConfig = dependencies.readConfig ?? readDeploymentConfig;
  const copyData = dependencies.copyData ?? copyAndVerifyLegacyData;
  const switchStorage = dependencies.switchStorage ?? switchDeploymentStorage;
  const restoreStorage = dependencies.restoreStorage ?? restoreDeploymentStorage;
  const createController = dependencies.createController ?? createSystemdMigrationController;
  const currentConfig = validateCurrentDeploymentConfig(readConfig(plan.configFile, { requireRootOwner }));
  if (JSON.stringify(currentConfig) !== JSON.stringify(plan.config)) {
    throw new Error('Deployment config changed after migration preflight; refusing to stop the service');
  }
  const currentEnvironmentText = readProtectedEnvironmentFile(plan.environmentFile, plan.gid, requireRootOwner);
  assertRuntimePathsMatchConfig(parseEnvPathSettings(currentEnvironmentText), currentConfig);
  const originalConfigDigest = hashFile(plan.configFile);
  const originalEnvironmentDigest = hashFile(plan.environmentFile);
  const controller = createController({
    deploymentConfigPath: plan.configFile,
    requireRootOwner,
    ...(dependencies.systemdOptions ?? {}),
  });

  // Validate and capture the current unit before stopping the service or
  // copying any persistent data.
  const previousUnit = controller.inspectCurrentUnit();
  let serviceStopped = false;
  let storageSwitch;
  let installedUnit;
  let unitInstallAttempted = false;

  try {
    controller.stopAndVerifyInactive();
    serviceStopped = true;

    const copied = copyData({
      installRoot: plan.installationRoot,
      sourceDirectory: plan.sourceDirectory,
      destinationDirectory: plan.destinationDirectory,
      uid: plan.uid,
      gid: plan.gid,
    });
    if (copied?.verified !== true) {
      throw new Error('Legacy data copy engine did not return a verified result');
    }
    const copiedManifest = copied.manifest ?? copied.entries;
    if (JSON.stringify(copiedManifest) !== JSON.stringify(plan.manifest)) {
      throw new Error('Legacy source manifest changed after preflight; refusing to switch configuration');
    }
    if (!filesMatchOriginal(
      plan.configFile,
      plan.environmentFile,
      originalConfigDigest,
      originalEnvironmentDigest,
    )) {
      throw new Error('Deployment config or runtime environment changed during the copy; refusing to overwrite operator changes');
    }

    storageSwitch = switchStorage({
      configFile: plan.configFile,
      destinationDirectory: plan.destinationDirectory,
      expectedCurrentConfigSha256: originalConfigDigest,
      expectedCurrentEnvironmentSha256: originalEnvironmentDigest,
      requireRootOwner,
    });
    const migratedConfig = validateCurrentDeploymentConfig(readConfig(plan.configFile, { requireRootOwner }));
    if (migratedConfig.storage.dataDirectory !== plan.destinationDirectory) {
      throw new Error('Committed deployment config does not point to the verified migration destination');
    }
    const migratedEnvironmentText = readProtectedEnvironmentFile(
      migratedConfig.storage.environmentFile,
      plan.gid,
      requireRootOwner,
    );
    assertRuntimePathsMatchConfig(parseEnvPathSettings(migratedEnvironmentText), migratedConfig);

    unitInstallAttempted = true;
    installedUnit = controller.installGeneratedUnit({ config: migratedConfig, expectedPrevious: previousUnit });
    await controller.activateAndWaitReady({ config: migratedConfig });

    return Object.freeze({
      applied: true,
      verified: true,
      sourceDirectory: plan.sourceDirectory,
      destinationDirectory: plan.destinationDirectory,
      fileCount: plan.fileCount,
      directoryCount: plan.directoryCount,
      totalBytes: plan.totalBytes,
      configBackup: storageSwitch.configBackup,
      environmentBackup: storageSwitch.environmentBackup,
      unitBackup: installedUnit.backup?.path ?? null,
      sourceRetained: true,
    });
  } catch (migrationError) {
    const recovery = [];
    let rollbackSafe = serviceStopped;
    if (serviceStopped) {
      try {
        controller.stopAndVerifyInactive();
      } catch (error) {
        rollbackSafe = false;
        recovery.push('service stop verification before rollback: ' + error.message);
      }
    }
    if (!rollbackSafe) {
      const reason = serviceStopped
        ? 'Could not verify that the service is inactive before rollback; no further config or unit changes were attempted. The current migration state remains in place and the service may still be active.'
        : 'The initial service stop was not verified; migration aborted before copying and made no configuration or unit changes. Check systemctl status.';
      const retainedBackups = storageSwitch
        ? ' Retained config backup: ' + storageSwitch.configBackup
          + '; runtime environment backup: ' + storageSwitch.environmentBackup
          + (installedUnit?.backup?.path ? '; systemd unit backup: ' + installedUnit.backup.path : '') + '.'
        : '';
      throw new Error('Legacy data migration failed: ' + migrationError.message + '. ' + reason
        + ' The legacy source remains retained at ' + plan.sourceDirectory
        + ' and the destination, if created, is retained at ' + plan.destinationDirectory + '.'
        + retainedBackups
        + (recovery.length ? ' Recovery detail: ' + recovery.join('; ') : ''));
    }
    let configRestored = false;
    let unitRestored = !unitInstallAttempted;
    let serviceRecovered = false;
    let rollbackRestartAttempted = false;

    if (storageSwitch) {
      try {
        restoreStorage({
          configFile: plan.configFile,
          configBackup: storageSwitch.configBackup,
          environmentBackup: storageSwitch.environmentBackup,
          expectedCurrentDataDirectory: plan.destinationDirectory,
          expectedCurrentConfigSha256: storageSwitch.configSha256,
          expectedCurrentEnvironmentSha256: storageSwitch.environmentSha256,
          expectedConfigBackupSha256: storageSwitch.configBackupSha256,
          expectedEnvironmentBackupSha256: storageSwitch.environmentBackupSha256,
          requireRootOwner,
        });
        configRestored = filesMatchOriginal(
          plan.configFile,
          plan.environmentFile,
          originalConfigDigest,
          originalEnvironmentDigest,
        );
        if (!configRestored) throw new Error('Restored config/runtime files do not match their original digests');
      } catch (error) {
        recovery.push('configuration rollback: ' + error.message);
      }
    } else {
      configRestored = filesMatchOriginal(
        plan.configFile,
        plan.environmentFile,
        originalConfigDigest,
        originalEnvironmentDigest,
      );
      if (!configRestored) recovery.push('configuration files changed without a verified rollback');
    }

    if (unitInstallAttempted) {
      try {
        if (installedUnit) {
          if (configRestored) {
            rollbackRestartAttempted = true;
            await controller.restorePreviousUnit({
              snapshot: installedUnit,
              restartPreviousService: true,
              previousConfig: plan.config,
              configRestored: true,
            });
            serviceRecovered = true;
          } else {
            await controller.restorePreviousUnit({ snapshot: installedUnit });
          }
        } else if (migrationError.unitUnchanged) {
          const currentUnit = controller.inspectCurrentUnit();
          unitRestored = sameUnitSnapshots(currentUnit, previousUnit);
          if (!unitRestored) {
            recovery.push('systemd unit changed during migration; preserved the newer operator-managed unit and left the service stopped');
          }
        } else {
          controller.restoreInspectedUnit(previousUnit, { expectedCurrentSha256: migrationError.unitExpectedCurrentSha256 });
          unitRestored = true;
        }
        if (installedUnit) unitRestored = true;
      } catch (error) {
        // A failed rollback restart means the old unit may already be restored,
        // but the service is intentionally left stopped.
        if (/Previous unit was restored, but rollback service recovery failed/.test(error.message)) {
          try {
            controller.stopAndVerifyInactive();
            unitRestored = true;
          } catch (stopError) {
            recovery.push('rollback service stop verification: ' + stopError.message);
          }
        }
        recovery.push('systemd unit/service recovery: ' + error.message);
      }
    }

    if (serviceStopped && configRestored && unitRestored && !serviceRecovered && !rollbackRestartAttempted) {
      try {
        await controller.activateAndWaitReady({ config: plan.config });
        serviceRecovered = true;
      } catch (error) {
        try {
          controller.stopAndVerifyInactive();
        } catch (stopError) {
          recovery.push('old service stop verification: ' + stopError.message);
        }
        recovery.push('old service restart/readiness: ' + error.message);
      }
    }

    const recoveryText = recovery.length
      ? ' Recovery incomplete: ' + recovery.join('; ') + '. The service has not been deliberately restarted unless readiness was verified.'
      : (serviceRecovered
        ? ' Previous configuration and unit were restored and the old service passed readiness.'
        : ' Previous configuration and unit were restored; the service remains stopped.');
    throw new Error('Legacy data migration failed: ' + migrationError.message
      + '. The legacy source remains unchanged and retained at ' + plan.sourceDirectory
      + '; the destination is retained for inspection at ' + plan.destinationDirectory + '.'
      + recoveryText);
  }
}


function sameUnitSnapshots(left, right) {
  if (!left || !right || typeof left.exists !== 'boolean' || left.exists !== right.exists) return false;
  if (!left.exists) return true;
  return left.stat.mode === right.stat.mode
    && left.stat.uid === right.stat.uid
    && left.stat.gid === right.stat.gid
    && left.bytes.equals(right.bytes);
}


function validateCurrentDeploymentConfig(config) {
  const migrationPlan = planDeploymentConfigMigration(config);
  if (migrationPlan.changed) {
    throw new Error('Deployment config schema upgrade is required; run the explicit deployment-config migration before moving data');
  }
  return migrationPlan.config;
}

function publicPlan(plan) {
  return {
    configFile: plan.configFile,
    installationRoot: plan.installationRoot,
    sourceDirectory: plan.sourceDirectory,
    destinationDirectory: plan.destinationDirectory,
    serviceUser: plan.serviceUser,
    serviceGroup: plan.serviceGroup,
    uid: plan.uid,
    gid: plan.gid,
    fileCount: plan.fileCount,
    directoryCount: plan.directoryCount,
    totalBytes: plan.totalBytes,
    manifest: plan.manifest,
  };
}

function resolveServiceIdentity(config) {
  const uidText = execFileSync('id', ['-u', config.service.user], { encoding: 'utf8' }).trim();
  const groupText = execFileSync('getent', ['group', config.service.group], { encoding: 'utf8' }).trim();
  const uid = Number(uidText);
  const fields = groupText.split(':');
  const gid = Number(fields[2]);
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid <= 0) {
    throw new Error('Could not resolve the configured non-root service UID/GID');
  }
  if (config.service.user === 'root' || config.service.group === 'root' || uid === 0) {
    throw new Error('System-wide Entry migration requires a dedicated non-root service identity');
  }
  return { uid, gid };
}

function readProtectedEnvironmentFile(filePath, serviceGid, requireRootOwner) {
  const absolute = validateAbsolutePath(filePath, 'Runtime environment file');
  const stat = fs.lstatSync(absolute);
  if (stat.isSymbolicLink() || !stat.isFile()
      || (requireRootOwner && stat.uid !== 0)
      || stat.gid !== serviceGid
      || (stat.mode & 0o022) !== 0
      || (stat.mode & 0o007) !== 0
      || (stat.mode & 0o040) === 0) {
    throw new Error('Runtime environment file must be a protected root-owned, service-group-readable regular file');
  }
  let directory = path.dirname(absolute);
  while (true) {
    const directoryStat = fs.lstatSync(directory);
    const stickyRootTempDirectory = directoryStat.uid === 0 && (directoryStat.mode & 0o1000) !== 0;
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()
        || fs.realpathSync(directory) !== directory
        || (requireRootOwner && directoryStat.uid !== 0)
        || ((directoryStat.mode & 0o022) !== 0 && !stickyRootTempDirectory)) {
      throw new Error('Runtime environment parent directories must be protected real directories');
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  const fd = fs.openSync(absolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
      throw new Error('Runtime environment file changed during safe open');
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function assertRuntimePathsMatchConfig(settings, config) {
  if (Object.hasOwn(settings, 'DATA_DIR')
      && path.resolve(config.installation.root, settings.DATA_DIR) !== config.storage.dataDirectory) {
    throw new Error('Runtime DATA_DIR does not match the authoritative deployment config');
  }
  if (Object.hasOwn(settings, 'DB_PATH')
      && path.dirname(path.resolve(config.installation.root, settings.DB_PATH)) !== config.storage.dataDirectory) {
    throw new Error('Runtime DB_PATH does not match the authoritative deployment config');
  }
}

function filesMatchOriginal(configFile, environmentFile, configDigest, environmentDigest) {
  try {
    return hashFile(configFile) === configDigest && hashFile(environmentFile) === environmentDigest;
  } catch {
    return false;
  }
}

function hashFile(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function assertRootIfRequired(requireRootOwner) {
  if (requireRootOwner && typeof process.getuid === 'function' && process.getuid() !== 0) {
    throw new Error('System-wide legacy data migration requires root privileges');
  }
}

function validateAbsolutePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0]/.test(value)) {
    throw new Error(label + ' must be an absolute path without control characters');
  }
  return path.resolve(value);
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (option === '--help' || option === '-h') return { help: true };
    if (option === '--apply') {
      if (options.apply) throw new Error('Duplicate --apply option');
      options.apply = true;
      continue;
    }
    if (option === '--confirm') {
      if (options.confirmation !== undefined || !args[index + 1]) throw new Error('--confirm requires the exact confirmation phrase');
      options.confirmation = args[++index];
      continue;
    }
    if (option === '--config' || option === '--destination') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('Missing value for ' + option);
      const key = option === '--config' ? 'configFile' : 'destinationDirectory';
      if (Object.hasOwn(options, key)) throw new Error('Duplicate option: ' + option);
      options[key] = value;
      index += 1;
      continue;
    }
    throw new Error('Unknown option: ' + option);
  }
  if (options.confirmation && !options.apply) {
    throw new Error('--confirm is only valid with --apply');
  }
  return options;
}

const USAGE = `Usage:
  sudo node scripts/migrate-legacy-data.mjs [--config /etc/entry/entry.json] [--destination /var/lib/entry]
  sudo node scripts/migrate-legacy-data.mjs --apply --confirm MOVE-ENTRY-DATA [--config <path>] [--destination <path>]

Default: dry-run only. Apply requires root, --apply and the exact confirmation phrase.
The source is always <installation.root>/src/data; explicit external data paths are never inferred or migrated.
The original source is retained after success and failure.
`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(USAGE);
    } else {
      const result = await migrateLegacyData(options);
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    }
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
