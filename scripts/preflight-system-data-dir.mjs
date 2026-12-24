#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readDeploymentConfig } from './read-deployment-config.mjs';
import { readEnvPathSettings } from './read-env-file.mjs';
import { resolveDataDirectory } from './resolve-data-dir.mjs';
import { validateExternalDataDirectory } from './validate-external-data-dir.mjs';
import { DEFAULT_SYSTEM_DATA_DIRECTORY, provisionSystemDataDirectory, validateProtectedParents } from './provision-system-data-dir.mjs';
import { verifyLinuxDataPathTrust } from './verify-linux-data-path-trust.mjs';

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (!['--config-file', '--install-root', '--legacy-env-file', '--service-user', '--service-group', '--data-dir'].includes(option)) {
      throw new Error('Unknown option: ' + option);
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error('Missing value for ' + option);
    const key = option.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (Object.hasOwn(values, key)) throw new Error('Duplicate option: ' + option);
    values[key] = value;
    index += 1;
  }
  for (const key of ['configFile', 'installRoot', 'legacyEnvFile', 'serviceUser', 'serviceGroup']) {
    if (!values[key]) throw new Error('Missing required option: --' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()));
  }
  return values;
}

function resolveIdentity(serviceUser, serviceGroup) {
  const uidResult = spawnSync('id', ['-u', serviceUser], { encoding: 'utf8' });
  const groupResult = spawnSync('getent', ['group', serviceGroup], { encoding: 'utf8' });
  if (uidResult.status !== 0 || groupResult.status !== 0) {
    throw new Error('Cannot resolve the configured service UID and GID.');
  }
  const uid = Number(String(uidResult.stdout).trim());
  const fields = String(groupResult.stdout).trim().split(':');
  const gid = Number(fields[2]);
  if (!Number.isSafeInteger(uid) || uid <= 0 || fields[0] !== serviceGroup
      || fields.length < 4 || !Number.isSafeInteger(gid) || gid <= 0) {
    throw new Error('Configured service UID/GID is invalid.');
  }
  return { uid, gid };
}

/**
 * Resolve and validate system-wide DATA_DIR without creating or repairing the
 * target/ancestor directories or changing their metadata/configuration. Existing
 * access validators may create and remove a uniquely named temporary probe file.
 */
export function preflightSystemDataDirectory({
  configFile,
  installRoot,
  legacyEnvFile,
  serviceUser,
  serviceGroup,
  dataDirOverride,
  fsApi = fs,
  readConfig = readDeploymentConfig,
  readEnv = readEnvPathSettings,
  verifyPathTrust = verifyLinuxDataPathTrust,
  validateExternal = validateExternalDataDirectory,
  provisionManaged = provisionSystemDataDirectory,
  validateManagedParents = validateProtectedParents,
  resolveServiceIdentity = resolveIdentity,
  platform = process.platform,
} = {}) {
  if (platform !== 'linux') throw new Error('System-wide DATA_DIR preflight is supported only on Linux.');
  if (typeof installRoot !== 'string' || !path.isAbsolute(installRoot)
      || typeof legacyEnvFile !== 'string' || !path.isAbsolute(legacyEnvFile)
      || typeof configFile !== 'string' || !path.isAbsolute(configFile)) {
    throw new Error('Config, install-root and legacy environment paths must be absolute.');
  }

  let config = null;
  let configExists = true;
  try {
    fsApi.lstatSync(configFile);
  } catch (error) {
    if (error.code === 'ENOENT') configExists = false;
    else throw error;
  }
  if (configExists) config = readConfig(configFile, { requireRootOwner: true });

  let effectiveUser = config?.service.user ?? serviceUser;
  let effectiveGroup = config?.service.group ?? serviceGroup;
  if (!effectiveUser || !effectiveGroup || effectiveUser === 'root' || effectiveGroup === 'root') {
    throw new Error('A configured non-root service user and group are required for DATA_DIR preflight.');
  }
  if (config && (config.installation.root !== path.resolve(installRoot))) {
    throw new Error('Deployment config installation.root does not match the requested install directory.');
  }
  if (config && serviceUser && (config.service.user !== serviceUser || config.service.group !== serviceGroup)) {
    throw new Error('Deployment config service identity does not match the installer identity.');
  }

  const envSettings = config ? {} : readEnv(legacyEnvFile);
  const dataDirectory = config
    ? config.storage.dataDirectory
    : resolveDataDirectory({
      installDir: installRoot,
      envSettings,
      ...(dataDirOverride !== undefined ? { dataDirOverride } : {}),
      systemWide: true,
    });
  if (!config && dataDirOverride !== undefined && Object.hasOwn(envSettings, 'DATA_DIR')) {
    const existing = resolveDataDirectory({ installDir: installRoot, envSettings, systemWide: true });
    if (existing !== dataDirectory) {
      throw new Error('Changing an existing legacy DATA_DIR requires the explicit verified migration workflow.');
    }
  }
  if (config && dataDirOverride !== undefined) {
    const requested = resolveDataDirectory({ installDir: installRoot, dataDirOverride, systemWide: true });
    if (requested !== dataDirectory) {
      throw new Error('Changing an existing data directory requires the explicit verified migration workflow.');
    }
  }

  const identity = resolveServiceIdentity(effectiveUser, effectiveGroup);
  if (dataDirectory === DEFAULT_SYSTEM_DATA_DIRECTORY) {
    let targetExists = true;
    try {
      const stat = fsApi.lstatSync(dataDirectory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error('Managed system data directory must be a real directory: ' + dataDirectory);
      }
    } catch (error) {
      if (error.code === 'ENOENT') targetExists = false;
      else throw error;
    }
    if (targetExists) {
      provisionManaged({
        dataDirectory,
        serviceUser: effectiveUser,
        serviceGroup: effectiveGroup,
        serviceUid: identity.uid,
        serviceGid: identity.gid,
        fsApi,
        requireRoot: true,
      });
    } else {
      validateManagedParents(fsApi, dataDirectory);
      verifyPathTrust({
        target: path.dirname(dataDirectory),
        serviceUser: effectiveUser,
        serviceGroup: effectiveGroup,
        fsApi,
        platform,
      });
    }
  } else {
    validateExternal({
      dataDirectory,
      serviceUser: effectiveUser,
      serviceGroup: effectiveGroup,
      fsApi,
    });
  }

  return Object.freeze({
    directory: dataDirectory,
    serviceUser: effectiveUser,
    serviceGroup: effectiveGroup,
    managed: dataDirectory === DEFAULT_SYSTEM_DATA_DIRECTORY,
    created: false,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = preflightSystemDataDirectory(options);
    process.stdout.write('Verified system-wide DATA_DIR preflight: ' + result.directory
      + ' (' + result.serviceUser + ':' + result.serviceGroup + '; no persistent path or metadata changes made).\\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\\n');
    process.exit(1);
  }
}
