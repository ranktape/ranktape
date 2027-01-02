import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';

/**
 * Skills: ways of working an AI app loads by itself when the person asks for that job (set up, one page, the
 * week). The same three files our plugins carry (listings/skills).
 */
export const SKILLS_FOLDER = join(import.meta.dir, '../../../../listings/skills');

async function load() {
  const names = readdirSync(SKILLS_FOLDER).filter((n) => !n.startsWith('.'));
  return SkillsExtension.load(
    memorySkillFiles(
      Object.fromEntries(names.map((n) => [`${n}/SKILL.md`, readFileSync(join(SKILLS_FOLDER, n, 'SKILL.md'), 'utf8')])),
    ),
  );
}

/**
 * Null when the files are missing or wrong: the tools matter more, so the connector starts without them and
 * says so.
 */
export const skills = await load().catch((e) => {
  console.error('[mcp] the skills could not be loaded:', (e as Error).message);
  return null;
});
