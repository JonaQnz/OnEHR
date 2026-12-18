import fs from 'fs';
import path from 'path';

export interface SeedTestTemplatesOptions {
  env?: NodeJS.ProcessEnv;
  dir?: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  retryDelayMs?: number;
}

export interface SeedTestTemplatesResult {
  uploaded: string[];
  existing: string[];
  failed: string[];
  skipped: boolean;
}

const MAX_ATTEMPTS = 11; // initial run + up to 10 retries
const TEMPLATE_ID_PATTERN = /<template_id>\s*<value>([^<]+)<\/value>/;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Uploads the bundled UI test templates into the TEST-only compose EHRbase.
 * Opt-in via APP_ENV=test + ONEHR_TEST_EHRBASE_URL; errors are logged and
 * never thrown so API startup does not depend on EHRbase. */
export async function seedTestTemplates(options: SeedTestTemplatesOptions = {}): Promise<SeedTestTemplatesResult> {
  const env = options.env ?? process.env;
  const log = options.log ?? console.log;
  const skippedResult: SeedTestTemplatesResult = { uploaded: [], existing: [], failed: [], skipped: true };

  try {
    if (env.APP_ENV !== 'test') return skippedResult;
    const testUrl = env.ONEHR_TEST_EHRBASE_URL?.trim().replace(/\/+$/, '');
    if (!testUrl) return skippedResult;

    const dir = options.dir ?? env.ONEHR_TEST_TEMPLATE_DIR ?? path.resolve(__dirname, '../../../../tests/fixtures/ui-test-templates');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return skippedResult;

    const files = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith('.opt.xml'))
      .sort();
    if (files.length === 0) return { uploaded: [], existing: [], failed: [], skipped: false };

    const url = `${testUrl}/ehrbase/rest/openehr/v1/definition/template/adl1.4`;
    const fetchImpl = options.fetchImpl ?? fetch;
    const retryDelayMs = options.retryDelayMs ?? 15000;

    let lastResult: SeedTestTemplatesResult = { uploaded: [], existing: [], failed: [], skipped: false };

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const result: SeedTestTemplatesResult = { uploaded: [], existing: [], failed: [], skipped: false };
      let networkErrors = 0;

      for (const file of files) {
        let templateId = file;
        let body: string;
        try {
          body = fs.readFileSync(path.join(dir, file), 'utf8');
          const match = body.match(TEMPLATE_ID_PATTERN);
          if (match && match[1].trim()) templateId = match[1].trim();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          result.failed.push(templateId);
          log(`[TEST TEMPLATE SEED] ${templateId} failed: read error ${message}`);
          continue;
        }

        try {
          // EHRbase answers 406 on this endpoint unless Accept is application/xml (as packages/openehr-architect-mcp/src/ehrbaseClient.ts uploadTemplate).
          const response = await fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
            body,
          });
          const status = response.status;
          if (status >= 200 && status < 300) {
            result.uploaded.push(templateId);
          } else if (status === 409) {
            result.existing.push(templateId);
          } else {
            const text = await response.text().catch(() => '');
            result.failed.push(templateId);
            log(`[TEST TEMPLATE SEED] ${templateId} failed: ${status} ${text.slice(0, 300)}`);
          }
        } catch (error) {
          networkErrors += 1;
          result.failed.push(templateId);
          const message = error instanceof Error ? error.message : String(error);
          log(`[TEST TEMPLATE SEED] ${templateId} failed: network error ${message}`);
        }
      }

      lastResult = result;
      const allNetworkErrors = networkErrors === files.length;
      if (!allNetworkErrors || attempt === MAX_ATTEMPTS - 1) break;
      await sleep(retryDelayMs);
    }

    log(`[TEST TEMPLATE SEED] uploaded=${lastResult.uploaded.length} existing=${lastResult.existing.length} failed=${lastResult.failed.length}`);
    return lastResult;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`[TEST TEMPLATE SEED] aborted: ${message}`);
    return skippedResult;
  }
}
