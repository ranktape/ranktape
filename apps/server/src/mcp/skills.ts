import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';

export const SKILLS_FOLDER = join(import.meta.dir, '../../../../listings/skills');

async function load() {
  const names = readdirSync(SKILLS_FOLDER).filter((n) => !n.startsWith('.'));
  return SkillsExtension.load(
    memorySkillFiles(
      Object.fromEntries(names.map((n) => [`${n}/SKILL.md`, readFileSync(join(SKILLS_FOLDER, n, 'SKILL.md'), 'utf8')])),
    ),
  );
}

export const skills = await load().catch((e) => {
  console.error('[mcp] the skills could not be loaded:', (e as Error).message);
  return null;
});
