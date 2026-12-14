// Preloaded into the ash build (node --import) to answer its Google requests
// from the JSON file in FAKE_DRIVE and log them to FAKE_DRIVE_LOG.
import { appendFileSync, readFileSync } from 'node:fs';

const FOLDER = 'application/vnd.google-apps.folder';

globalThis.fetch = async (input) => {
  const url = new URL(input);
  if (url.hostname === 'token.test') return Response.json({ access_token: 'test' });
  if (url.hostname !== 'www.googleapis.com') throw new Error(`unexpected request to ${url}`);

  const files = JSON.parse(readFileSync(process.env.FAKE_DRIVE, 'utf8'));
  const id = url.pathname.split('/files/')[1];
  const log = entry => appendFileSync(process.env.FAKE_DRIVE_LOG, `${JSON.stringify(entry)}\n`);
  if (id) {
    log({ download: id });
    return new Response(Buffer.from(files.find(f => f.id === id).content, 'base64'));
  }
  const parents = [...url.searchParams.get('q').matchAll(/'([^']+)' in parents/g)].map(m => m[1]);
  log({ list: parents });
  // Like the real API: several shared-drive folders without corpora=allDrives
  // gives an empty list, not an error.
  const blind = parents.length > 1 && url.searchParams.get('corpora') !== 'allDrives';
  return Response.json({
    files: blind ? [] : files
      .filter(f => parents.includes(f.parent))
      .map(({ content, parent, ...f }) => ({ ...f, parents: [parent], mimeType: content ? 'application/octet-stream' : FOLDER })),
  });
};
