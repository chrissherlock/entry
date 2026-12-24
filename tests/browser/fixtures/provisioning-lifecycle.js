import fs from 'node:fs';
import path from 'node:path';

const STATE_FILENAME = '.entry-e2e-provisioning-state.json';

function statePath(dataDir) {
  return path.join(path.resolve(dataDir), STATE_FILENAME);
}

function readState(dataDir) {
  const filename = statePath(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(filename, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  let state;
  try {
    state = JSON.parse(raw);
  } catch {
    throw new Error('Playwright provisioning state is unreadable; refusing to reuse this runner data directory.');
  }
  if (state?.version !== 1 || !['in_progress', 'failed', 'complete'].includes(state.status)) {
    throw new Error('Playwright provisioning state is invalid; refusing to reuse this runner data directory.');
  }
  return state;
}

function writeState(dataDir, state, { exclusive = false } = {}) {
  const filename = statePath(dataDir);
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  if (exclusive) {
    const descriptor = fs.openSync(filename, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, serialized, 'utf8');
    } finally {
      fs.closeSync(descriptor);
    }
    return;
  }

  const temporary = `${filename}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, serialized, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try {
    fs.renameSync(temporary, filename);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function describeExistingState(state) {
  const stage = state.stage ? ` during stage "${state.stage}"` : '';
  const failure = state.failureType ? ` (original error type: ${state.failureType})` : '';
  return new Error(
    `Playwright Entry environment provisioning has already been attempted (state: ${state.status})${stage}${failure}. ` +
    'This runner data directory is poisoned; refusing to reuse or mutate it. ' +
    'See the first worker\'s fixture error for the original failure. The runner must finish and a new run must use a fresh data directory.'
  );
}

export function assertProvisioningNotAttempted(dataDir) {
  const state = readState(dataDir);
  if (state) throw describeExistingState(state);
}

export async function runProvisioningLifecycle(dataDir, provision) {
  assertProvisioningNotAttempted(dataDir);
  let state = {
    version: 1,
    status: 'in_progress',
    stage: 'starting',
    startedAt: new Date().toISOString(),
  };

  try {
    writeState(dataDir, state, { exclusive: true });
  } catch (error) {
    if (error.code === 'EEXIST') {
      const existing = readState(dataDir);
      if (existing) throw describeExistingState(existing);
    }
    throw error;
  }

  const setStage = (stage) => {
    state = { ...state, stage };
    writeState(dataDir, state);
  };

  try {
    const result = await provision(setStage);
    state = {
      ...state,
      status: 'complete',
      completedAt: new Date().toISOString(),
    };
    writeState(dataDir, state);
    return result;
  } catch (error) {
    try {
      state = {
        ...state,
        status: 'failed',
        failureType: error?.name || 'Error',
        failedAt: new Date().toISOString(),
      };
      writeState(dataDir, state);
    } catch (stateError) {
      // Preserve the original provisioning error; the in-progress marker
      // remains fail-closed if the failure record itself cannot be written.
      error.provisioningStateWriteError = stateError;
    }
    throw error;
  }
}
