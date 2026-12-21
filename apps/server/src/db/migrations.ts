// Pure helpers for migration files: read them, checksum them, decide what still has to run.
// Running them against the database is in migrate.ts.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// apps/server/migrations. The same relative path works from src/db and from dist/db.
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

export interface MigrationFile {
  version: string; // "001"
  name: string; // "initial_schema"
  fileName: string; // "001_initial_schema.sql"
  sql: string;
  checksum: string;
}

// What schema_migrations remembers about an applied migration.
export interface AppliedMigration {
  version: string;
  checksum: string;
}

export class MigrationError extends Error {
  override name = 'MigrationError';
}

const FILE_NAME = /^(\d{3})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;

export function parseMigrationFileName(fileName: string): { version: string; name: string } | null {
  const match = FILE_NAME.exec(fileName);
  if (match === null) {
    return null;
  }
  return { version: match[1] ?? '', name: match[2] ?? '' };
}

// sha256 of the SQL with line endings normalised, so the same file checked out
// with Windows (CRLF) line endings has the same checksum.
export function checksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

export async function loadMigrationFiles(dir: string): Promise<MigrationFile[]> {
  const files: MigrationFile[] = [];
  const seen = new Set<string>();

  for (const fileName of await readdir(dir)) {
    if (!fileName.endsWith('.sql')) {
      continue;
    }
    const parsed = parseMigrationFileName(fileName);
    if (parsed === null) {
      throw new MigrationError(
        `Migration file ${fileName} must be named NNN_name.sql (e.g. 002_add_index.sql)`,
      );
    }
    if (seen.has(parsed.version)) {
      throw new MigrationError(`Two migration files use version ${parsed.version}`);
    }
    seen.add(parsed.version);
    const sql = await readFile(path.join(dir, fileName), 'utf8');
    files.push({ ...parsed, fileName, sql, checksum: checksum(sql) });
  }

  return files.sort((a, b) => a.version.localeCompare(b.version));
}

// Returns the migrations that still have to run, in order. Throws if the
// history looks wrong, instead of guessing: migrations already applied must
// never change, disappear, or get a new one slotted in before them.
export function planMigrations(
  files: MigrationFile[],
  applied: AppliedMigration[],
): MigrationFile[] {
  const filesByVersion = new Map(files.map((file) => [file.version, file]));

  for (const done of applied) {
    const file = filesByVersion.get(done.version);
    if (file === undefined) {
      throw new MigrationError(
        `Migration ${done.version} is recorded as applied but its file is missing`,
      );
    }
    if (file.checksum !== done.checksum) {
      throw new MigrationError(
        `Migration ${file.fileName} was changed after it was applied; add a new migration instead`,
      );
    }
  }

  const appliedVersions = new Set(applied.map((done) => done.version));
  const latestApplied = applied
    .map((done) => done.version)
    .sort()
    .at(-1);
  const pending = files
    .filter((file) => !appliedVersions.has(file.version))
    .sort((a, b) => a.version.localeCompare(b.version));

  const outOfOrder = pending.find(
    (file) => latestApplied !== undefined && file.version < latestApplied,
  );
  if (outOfOrder !== undefined) {
    throw new MigrationError(
      `Migration ${outOfOrder.fileName} is out of order: ${latestApplied} is already applied`,
    );
  }

  return pending;
}
