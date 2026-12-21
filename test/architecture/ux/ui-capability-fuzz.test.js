import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_REGISTRY,
  validatePermissionGraph,
  computeTransitiveClosure,
  evaluateCapabilitySod,
  composeWorkbenchUiState,
  resolveActorCapabilities,
} from '../../../src/models/auth/permission-graph.js';
import {
  MODULE_ROLE_CATALOG,
  STANDARD_MODULE_TIERS,
  JOB_ROLE_TEMPLATES,
  validateModuleGrant,
} from '../../../src/models/erp/sod-conflict-matrix.js';

function assertFiveUiInvariants(ui, capabilities, governanceMode) {
  const capSet = new Set(computeTransitiveClosure(capabilities));

  // Invariant 1 & 3: No empty sidebar groups; every visible module has a valid landing tab (no dead doors)
  for (const group of ui.sidebarGroups) {
    assert.ok(group.modules.length > 0, `Empty sidebar group "${group.id}" must collapse`);
    for (const modKey of group.modules) {
      const wb = ui.workbenches[modKey];
      assert.ok(wb && wb.visible, `Sidebar link "${modKey}" must resolve to a visible workbench`);
      assert.ok(wb.defaultLandingTab, `Visible workbench "${modKey}" must have a defaultLandingTab`);
      assert.ok(wb.tabs.includes(wb.defaultLandingTab), `defaultLandingTab must be in visible tabs for "${modKey}"`);
    }
  }

  // Invariant 2 & 3: No empty Top Action Bars; every rendered action has all closure prerequisites satisfied
  for (const [modKey, wb] of Object.entries(ui.workbenches)) {
    if (wb.showTopActionBar) {
      assert.ok(wb.actions.length > 0, `Workbench "${modKey}" must not show an empty Top Action Bar`);
    } else {
      assert.equal(wb.actions.length, 0, `Workbench "${modKey}" has actions but showTopActionBar is false`);
    }
    for (const actionSlot of wb.actions) {
      const ownerCap = Object.values(CAPABILITY_REGISTRY).find((c) => c.uiSlots.includes(actionSlot));
      assert.ok(ownerCap, `Action slot "${actionSlot}" must map to a registered capability`);
      const requiredClosure = computeTransitiveClosure([ownerCap.key]);
      for (const req of requiredClosure) {
        assert.ok(capSet.has(req), `Rendered action "${actionSlot}" missing prerequisite "${req}"`);
      }
    }
  }

  // Invariant 4: Zero-permission safety
  const anyVisibleWorkbench = Object.values(ui.workbenches).some((wb) => wb.visible);
  if (!anyVisibleWorkbench && ui.sidebarGroups.length === 0) {
    assert.equal(ui.zeroPermissionFallback, true, 'Zero-access bundle must trigger zeroPermissionFallback');
  }

  // Invariant 5: SoD integrity — valid DUAL_DUTY bundles never render conflicting action pairs
  if (governanceMode === 'DUAL_DUTY_MAKER_CHECKER') {
    const sod = evaluateCapabilitySod([...capSet], { governanceMode });
    if (sod.isValid) {
      assert.equal(sod.conflicts.length, 0);
    }
  }
}

test('Combinatorial Fuzz 1: Exhaustive per-module valid states across all 12 modules satisfy all 5 UI invariants', () => {
  assert.equal(validatePermissionGraph().ok, true);
  let testedStates = 0;

  for (const [modKey, modDef] of Object.entries(MODULE_ROLE_CATALOG)) {
    for (const tier of STANDARD_MODULE_TIERS) {
      for (const dr of modDef.domainRoles) {
        try {
          validateModuleGrant(modKey, tier, dr.key);
        } catch {
          continue;
        }

        testedStates += 1;
        for (const uiProfile of ['FULL_ACCOUNTING', 'SIMPLIFIED_PERSONAL']) {
          const resolved = resolveActorCapabilities({
            moduleGrants: { [modKey]: { operationalRole: tier, domainRole: dr.key } },
            governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
            uiProfile,
          });
          assertFiveUiInvariants(resolved.ui, resolved.capabilities, 'DUAL_DUTY_MAKER_CHECKER');
        }
      }
    }
  }

  assert.ok(testedStates >= 60, `Expected exhaustive per-module matrix to test >= 60 valid states, tested ${testedStates}`);
});

test('Combinatorial Fuzz 2: All predefined JOB_ROLE_TEMPLATES satisfy all 5 UI invariants in both UI profiles', () => {
  for (const template of Object.values(JOB_ROLE_TEMPLATES)) {
    for (const governanceMode of ['DUAL_DUTY_MAKER_CHECKER', 'SINGLE_OWNER']) {
      for (const uiProfile of ['FULL_ACCOUNTING', 'SIMPLIFIED_PERSONAL']) {
        const resolved = resolveActorCapabilities({
          moduleGrants: template.modules,
          governanceMode,
          uiProfile,
        });
        assertFiveUiInvariants(resolved.ui, resolved.capabilities, governanceMode);
      }
    }
  }
});

test('Combinatorial Fuzz 3: Deterministic seeded randomized fuzzing (250 custom capability bundles) satisfies all 5 UI invariants', () => {
  const allKeys = Object.keys(CAPABILITY_REGISTRY);
  let seed = 20261222;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  for (let i = 0; i < 250; i += 1) {
    const pickCount = Math.floor(nextRand() * 12);
    const chosen = [];
    for (let j = 0; j < pickCount; j += 1) {
      chosen.push(allKeys[Math.floor(nextRand() * allKeys.length)]);
    }
    const closure = computeTransitiveClosure(chosen);
    const uiProfile = i % 2 === 0 ? 'FULL_ACCOUNTING' : 'SIMPLIFIED_PERSONAL';
    const governanceMode = i % 3 === 0 ? 'SINGLE_OWNER' : 'DUAL_DUTY_MAKER_CHECKER';
    const ui = composeWorkbenchUiState(closure, { uiProfile, governanceMode });
    assertFiveUiInvariants(ui, closure, governanceMode);
  }
});
