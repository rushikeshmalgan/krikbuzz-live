import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checksum,
  loadMigrationFiles,
  MIGRATIONS_DIR,
  parseMigrationFileName,
  planMigrations,
  type MigrationFile,
} from './migrations.js';

function file(version: string, sql = `-- ${version}`): MigrationFile {
  return {
    version,
    name: `m${version}`,
    fileName: `${version}_m${version}.sql`,
    sql,
    checksum: checksum(sql),
  };
}

describe('parseMigrationFileName', () => {
  it('reads the version and name from NNN_name.sql', () => {
    expect(parseMigrationFileName('001_initial_schema.sql')).toEqual({
      version: '001',
      name: 'initial_schema',
    });
  });

  it.each(['1_initial.sql', '001-initial.sql', '001_Initial.sql', '001_initial.txt', '001_.sql'])(
    'rejects %s',
    (fileName) => {
      expect(parseMigrationFileName(fileName)).toBeNull();
    },
  );
});

describe('checksum', () => {
  it('changes when the SQL changes', () => {
    expect(checksum('SELECT 1;')).not.toBe(checksum('SELECT 2;'));
  });

  it('ignores Windows line endings, so a CRLF checkout has the same checksum', () => {
    expect(checksum('SELECT 1;\r\nSELECT 2;\r\n')).toBe(checksum('SELECT 1;\nSELECT 2;\n'));
  });
});

describe('planMigrations', () => {
  it('returns every file in version order when nothing is applied', () => {
    const pending = planMigrations([file('002'), file('001')], []);

    expect(pending.map((m) => m.version)).toEqual(['001', '002']);
  });

  it('returns only files that are not applied yet', () => {
    const one = file('001');

    expect(planMigrations([one, file('002')], [one]).map((m) => m.version)).toEqual(['002']);
  });

  it('returns nothing when everything is applied', () => {
    const one = file('001');

    expect(planMigrations([one], [one])).toEqual([]);
  });

  it('refuses when an applied migration was edited afterwards', () => {
    const applied = file('001', 'CREATE TABLE a ();');
    const edited = file('001', 'CREATE TABLE a (id int);');

    expect(() => planMigrations([edited], [applied])).toThrow(/changed after it was applied/);
  });

  it('refuses when an applied migration has no file any more', () => {
    expect(() => planMigrations([], [file('001')])).toThrow(/file is missing/);
  });

  it('refuses a new migration numbered below one already applied', () => {
    const two = file('002');

    expect(() => planMigrations([file('001'), two], [two])).toThrow(/out of order/);
  });
});

describe('loadMigrationFiles', () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  async function dirWith(files: Record<string, string>): Promise<string> {
    dir = await mkdtemp(path.join(tmpdir(), 'krikbuzz-migrations-'));
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(dir, name), content);
    }
    return dir;
  }

  it('loads .sql files sorted by version and ignores other files', async () => {
    const loaded = await loadMigrationFiles(
      await dirWith({
        '002_second.sql': 'SELECT 2;',
        '001_first.sql': 'SELECT 1;',
        'README.md': 'notes',
      }),
    );

    expect(loaded.map((m) => m.fileName)).toEqual(['001_first.sql', '002_second.sql']);
    expect(loaded[0]?.sql).toBe('SELECT 1;');
    expect(loaded[0]?.checksum).toBe(checksum('SELECT 1;'));
  });

  it('refuses a .sql file with a badly formed name', async () => {
    await expect(loadMigrationFiles(await dirWith({ '1_first.sql': 'SELECT 1;' }))).rejects.toThrow(
      /1_first\.sql/,
    );
  });

  it('refuses two files with the same version', async () => {
    const twoOnes = await dirWith({ '001_a.sql': 'SELECT 1;', '001_b.sql': 'SELECT 2;' });

    await expect(loadMigrationFiles(twoOnes)).rejects.toThrow(/version 001/);
  });

  it('finds the real migrations folder with 001_initial_schema.sql first', async () => {
    const loaded = await loadMigrationFiles(MIGRATIONS_DIR);

    expect(loaded[0]?.fileName).toBe('001_initial_schema.sql');
  });
});
