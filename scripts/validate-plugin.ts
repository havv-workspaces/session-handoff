// Validates plugin structure: manifests, name consistency, skills frontmatter. Exit code 1 on problems.
// Usage: node scripts/validate-plugin.ts [pluginRoot]
import fs from 'node:fs';
import path from 'node:path';

export function validatePlugin(root: string): string[] {
  const problems: string[] = [];
  const readJson = (rel: string) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
    } catch (e) {
      problems.push(`${rel}: cannot read/parse (${(e as Error).message})`);
      return null;
    }
  };
  const plugin = readJson('.claude-plugin/plugin.json');
  const market = readJson('.claude-plugin/marketplace.json');
  if (plugin && !plugin.name) problems.push('plugin.json: missing name');
  if (plugin && market) {
    const entry = (market.plugins ?? []).find((p: { name: string }) => p.name === plugin.name);
    if (!entry) problems.push(`marketplace.json: no plugin entry named "${plugin.name}"`);
    else if (entry.version !== plugin.version) problems.push('marketplace.json: version differs from plugin.json');
  }
  const skillsDir = path.join(root, 'skills');
  const skills = fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir) : [];
  if (skills.length === 0) problems.push('skills/: empty');
  for (const s of skills) {
    const file = path.join(skillsDir, s, 'SKILL.md');
    if (!fs.existsSync(file)) {
      problems.push(`skills/${s}: missing SKILL.md`);
      continue;
    }
    const m = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) {
      problems.push(`skills/${s}/SKILL.md: missing frontmatter`);
      continue;
    }
    const name = m[1].match(/^name:\s*(.+)$/m)?.[1].trim();
    const desc = m[1].match(/^description:\s*(.+)$/m)?.[1].trim();
    if (name !== s) problems.push(`skills/${s}/SKILL.md: name "${name}" != directory`);
    if (!desc || desc.length < 40) problems.push(`skills/${s}/SKILL.md: description missing or too short`);
    if (desc && !/^Use when/i.test(desc)) problems.push(`skills/${s}/SKILL.md: description should start with "Use when"`);
  }
  const hooks = readJson('hooks/hooks.json');
  const events = Object.keys(hooks?.hooks ?? {});
  if (hooks && events.length === 0) problems.push('hooks/hooks.json: no events');
  for (const ev of events) {
    for (const g of hooks.hooks[ev] ?? []) {
      for (const h of g.hooks ?? []) {
        if (h.type !== 'command' || typeof h.command !== 'string') problems.push(`hooks/hooks.json: ${ev} has a non-command hook`);
        else {
          // exec form (command + args, no shell) or shell form (one command string); look at every string that can name a file
          const parts = [h.command, ...(Array.isArray(h.args) ? h.args.filter((a: unknown) => typeof a === 'string') : [])];
          const text = parts.join(' ');
          if (!text.includes('${CLAUDE_PLUGIN_ROOT}')) problems.push(`hooks/hooks.json: ${ev} command should use \${CLAUDE_PLUGIN_ROOT}`);
          if (h.args !== undefined && !Array.isArray(h.args)) problems.push(`hooks/hooks.json: ${ev} args must be an array`);
          // every file the command points at under the plugin root must exist (hooks run from the committed dist/)
          for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"']+)/g)) {
            if (!fs.existsSync(path.join(root, m[1]))) problems.push(`hooks/hooks.json: ${ev} points at missing file ${m[1]}`);
          }
        }
      }
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..'));
  const problems = validatePlugin(root);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log('plugin OK');
}
