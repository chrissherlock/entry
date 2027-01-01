#!/usr/bin/env node
'use strict';

const { execFileSync } = require('child_process');

const MENU_STYLE = 'bg=#242428,fg=#ECECEF';
const BORDER_STYLE = 'fg=#3A3A3F';
const SELECTED_STYLE = 'bg=#8B7CF6,fg=#1E1E24,bold';

const GROUPS = [
  {
    name: 'Session',
    commands: [
      ['init', 'Create project context file'],
      ['summary', 'Generate project summary'],
      ['compress', 'Compress chat history'],
      ['compress-fast', 'Fast compression without AI'],
      ['resume', 'Resume a previous session'],
      ['recap', 'Generate one-line session recap'],
      ['restore', 'Revert files to checkpoint'],
      ['delete', 'Delete a previous session'],
      ['branch', 'Fork conversation into new session'],
      ['fork', 'Spawn background agent with context'],
      ['rewind', 'Rewind to previous turn'],
      ['export', 'Export session history'],
      ['rename', 'Rename or tag session'],
      ['commit', 'Create git commit with AI message'],
      ['pr', 'Bind or unbind a GitHub PR'],
    ],
  },
  {
    name: 'Workspace',
    commands: [
      ['clear', 'Clear conversation history'],
      ['context', 'Show context window usage'],
      ['history', 'History display preferences'],
      ['diff', 'Open interactive diff viewer'],
      ['log', 'Open commit history viewer'],
      ['theme', 'Change visual theme'],
      ['vim', 'Toggle Vim input mode'],
      ['voice', 'Toggle voice dictation'],
      ['directory', 'Manage workspace directories'],
      ['cd', 'Move working directory'],
      ['editor', 'Select supported editor'],
      ['statusline', 'Configure status line'],
      ['terminal-setup', 'Configure terminal keybindings'],
      ['language', 'View or change language'],
    ],
  },
  {
    name: 'Tools',
    commands: [
      ['mcp', 'List MCP servers and tools'],
      ['import-config', 'Import MCP config from Claude'],
      ['tools', 'Display available tools'],
      ['extensions', 'Manage extensions'],
      ['hooks', 'Manage hooks'],
      ['permissions', 'Manage permission rules'],
      ['lsp', 'Show LSP server status'],
      ['ide', 'Manage IDE integration'],
      ['setup-github', 'Set up GitHub Actions'],
      ['reload-plugins', 'Reload extension changes'],
    ],
  },
  {
    name: 'Models and modes',
    commands: [
      ['model', 'Switch model'],
      ['effort', 'Set reasoning effort'],
      ['output-style', 'Choose output style'],
      ['approval-mode', 'Change approval mode'],
      ['plan', 'Toggle plan mode'],
      ['goal', 'Set or manage a Goal'],
      ['tasks', 'List background tasks'],
      ['workflows', 'Inspect workflow runs'],
      ['agents', 'Manage subagents'],
      ['arena', 'Manage Arena sessions'],
      ['insight', 'Generate programming insights'],
      ['peers', 'Review held peer messages'],
    ],
  },
  {
    name: 'Memory and extras',
    commands: [
      ['memory', 'Open Memory Manager'],
      ['remember', 'Save a durable memory'],
      ['forget', 'Remove auto-memory entries'],
      ['dream', 'Run auto-memory consolidation'],
      ['btw', 'Ask a side question'],
      ['advisor', 'Review the conversation'],
    ],
  },
  {
    name: 'Skills',
    commands: [
      ['skills', 'Browse, search, toggle, launch skills'],
      ['learn', 'Create project skill from a source'],
      ['curator', 'Manage inactive project auto-skills'],
      ['review', 'Multi-agent code review'],
      ['coordinate', 'Coordinate read-only workers'],
      ['loop', 'Run prompt on recurring schedule'],
      ['goal-draft', 'Draft a verifiable /goal'],
      ['autofix-pr', 'Watch and fix a PR'],
      ['simplify', 'Apply safe cleanup edits'],
      ['qc-helper', 'Qwen Code usage help'],
      ['agent-delegation', 'Load before delegating tasks'],
      ['batch', 'Process files in parallel'],
      ['batch-api', 'Prepare batch file transforms'],
      ['dataviz', 'Chart and visualization guidance'],
      ['extension-creator', 'Scaffold and test extensions'],
      ['stuck', 'Diagnose stuck Qwen sessions'],
      ['workflow-authoring', 'Author Workflow tool scripts'],
      ['workflow-creator', 'Create or reuse Dynamic Workflows'],
      ['zvec-grep-install', 'Install and connect zvec-grep'],
    ],
  },
  {
    name: 'System',
    commands: [
      ['help', 'Display help for commands'],
      ['status', 'Display version information'],
      ['stats', 'Open usage statistics'],
      ['settings', 'Open settings editor'],
      ['config', 'Get or set a setting'],
      ['auth', 'Change authentication method'],
      ['logout', 'Sign out of Qwen Subscription'],
      ['upgrade', 'Open Qwen subscription plans'],
      ['doctor', 'Run environment diagnostics'],
      ['docs', 'Open Qwen Code documentation'],
      ['bug', 'Submit issue about Qwen Code'],
      ['trust', 'Manage folder trust settings'],
      ['copy', 'Copy reply or code to clipboard'],
      ['quit', 'Exit Qwen Code immediately'],
    ],
  },
];

function clip(value, width) {
  const clean = String(value).replace(/\s+/g, ' ').trim();
  return clean.length > width ? clean.slice(0, width - 1) + '…' : clean;
}

function formatLabel(name, description) {
  const suffix = description ? ' - ' + clip(description, 64) : '';
  return ('/' + name + suffix).replace(/#/g, '##');
}

function quoteArg(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/#/g, '##') + '"';
}

function insertCommand(name) {
  return `send-keys -l ${quoteArg('/' + name + ' ')}`;
}

function menuOptions(title, extraArgs) {
  return [
    '-M',
    '-T', title.replace(/#/g, '##'),
    '-x', 'M',
    '-y', 'M',
    '-t', '{mouse}',
    '-s', MENU_STYLE,
    '-S', BORDER_STYLE,
    '-H', SELECTED_STYLE,
    ...extraArgs,
  ];
}

function groupMenuCommand(group) {
  const args = [
    'display-menu',
    '-M',
    '-T', quoteArg(`Commands - ${group.name}`),
    '-x', 'M',
    '-y', 'M',
    '-t', quoteArg('{mouse}'),
    '-s', quoteArg(MENU_STYLE),
    '-S', quoteArg(BORDER_STYLE),
    '-H', quoteArg(SELECTED_STYLE),
  ];
  for (const [name, description] of group.commands) {
    args.push(quoteArg(formatLabel(name, description)), quoteArg(''), quoteArg(insertCommand(name)));
  }
  return args.join(' ');
}

function escapeLabel(value) {
  return String(value).replace(/#/g, '##');
}

if (!process.argv.includes('--install')) process.exit(1);

const topArgs = menuOptions('Qwen Code commands', []);
for (const group of GROUPS) {
  topArgs.push(escapeLabel(`${group.name} (${group.commands.length})`), '', groupMenuCommand(group));
}
try {
  execFileSync('tmux', ['bind-key', '-T', 'root', 'MouseUp1Control3', 'display-menu', ...topArgs], {
    stdio: 'ignore',
  });
} catch {
  process.exit(1);
}
