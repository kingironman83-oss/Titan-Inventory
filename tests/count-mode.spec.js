// Count mode, from the phone's side.
//
// The backend suite proves the arithmetic and which cells get written. What it
// cannot see is what this app SENDS -- and the two-button design lives exactly
// there. The screen offers "Add to 105" and "Replace with 12" and never infers
// which; a species on three pallets is counted 12, then 8, then 6 and has to
// land on 26. Any version that guesses eventually guesses wrong in silence.
//
// So these tests assert on the request body, not just the screen.

const { test, expect } = require('@playwright/test');
const {
  item, stubBackend, bootApp, openCountOn, typeCount, countButtons,
} = require('./helpers');

const YARD = [
  item({ id: 1, name: 'Goldflame Spirea', qty: 93 }),
  item({ id: 2, name: 'Karl Foerster Reed Grass', qty: 65, category: 'LANDSCAPE' }),
];

const withYard = (extra) => Object.assign({ getAll: { items: YARD } }, extra);

// --- the two buttons -------------------------------------------------------

test('the screen offers both Add and Replace, and does the sum for you', async ({ page }) => {
  await stubBackend(page, withYard());
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 12);

  const btns = await countButtons(page);
  expect(btns.add.text, '93 on the sheet plus 12 counted').toContain('105');
  expect(btns.replace.text, 'replace sets it to what was counted').toContain('12');
  expect(btns.add.disabled).toBe(false);
  expect(btns.replace.disabled).toBe(false);
});

test('the count box ships blank and both buttons wait for a number', async ({ page }) => {
  await stubBackend(page, withYard());
  await bootApp(page);
  await openCountOn(page, 1);

  const value = await page.locator('#countNum').inputValue();
  expect(value, 'a judgment value is never pre-filled from the sheet or the tally').toBe('');

  const btns = await countButtons(page);
  expect(btns.add.disabled, 'nothing to commit until somebody counts something').toBe(true);
  expect(btns.replace.disabled).toBe(true);
});

test('a negative entry leaves both buttons disabled', async ({ page }) => {
  await stubBackend(page, withYard());
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, -4);

  const btns = await countButtons(page);
  expect(btns.add.disabled, 'minus four of anything is not a count').toBe(true);
  expect(btns.replace.disabled).toBe(true);
});

test('the field is a number pad, which is what keeps letters out', async ({ page }) => {
  // Letters never reach renderCountButtons() because the browser refuses them
  // at a type=number field -- Playwright cannot even type them. That guard is
  // structural, so it is the attributes that have to be pinned: switching this
  // to type=text would quietly hand the validation back to the app, which does
  // not check for it.
  await stubBackend(page, withYard());
  await bootApp(page);
  await openCountOn(page, 1);

  const field = await page.evaluate(() => {
    const el = document.getElementById('countNum');
    return { type: el.type, min: el.min, step: el.step, inputmode: el.inputMode };
  });

  expect(field.type).toBe('number');
  expect(field.min, 'the field itself refuses negatives before the app sees them').toBe('0');
  expect(field.step).toBe('1');
  expect(field.inputmode, 'a numeric keypad, not a full keyboard, in the yard').toBe('numeric');
});

test('zero is a real answer -- the pallet is empty', async ({ page }) => {
  await stubBackend(page, withYard());
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 0);

  const btns = await countButtons(page);
  expect(btns.replace.disabled, 'replacing with zero is how an empty pallet gets recorded').toBe(false);
  expect(btns.replace.text).toContain('0');
});

// --- what actually goes over the wire --------------------------------------

test('Add sends the number counted, not the total on the button', async ({ page }) => {
  // The button says "Add to 105". If 105 were sent with mode add, the sheet
  // would land on 198. The counted number is 12 and that is what must travel.
  const calls = await stubBackend(page, withYard({
    auditCount: { status: 'ok', before: 93, after: 105, delta: 12, lastAudited: '2026-09-20', auditedBy: 'Matt' },
  }));
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 12);
  await page.click('#countAddBtn');
  await page.waitForFunction(() => !document.getElementById('countAddBtn'), null, { timeout: 5000 })
    .catch(() => {});

  const sent = calls.filter((c) => c.action === 'auditCount');
  expect(sent.length, 'exactly one count was committed').toBe(1);
  expect(sent[0].body.mode).toBe('add');
  expect(sent[0].body.n, 'the raw count, never the button total').toBe(12);
  expect(String(sent[0].body.id)).toBe('1');
});

test('Replace sends the same number with the other mode', async ({ page }) => {
  const calls = await stubBackend(page, withYard({
    auditCount: { status: 'ok', before: 93, after: 12, delta: -81, lastAudited: '2026-09-20', auditedBy: 'Matt' },
  }));
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 12);
  await page.click('#countReplaceBtn');
  await page.waitForTimeout(300);

  const sent = calls.filter((c) => c.action === 'auditCount');
  expect(sent.length).toBe(1);
  expect(sent[0].body.mode, 'the mode is carried, never inferred from dates').toBe('replace');
  expect(sent[0].body.n).toBe(12);
});

test('the POST is text/plain, which is load-bearing', async ({ page }) => {
  // Apps Script does not answer the CORS preflight that application/json
  // triggers. Tidying this header breaks every write from the phone.
  const calls = await stubBackend(page, withYard({
    auditCount: { status: 'ok', before: 93, after: 105, delta: 12 },
  }));
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 12);
  await page.click('#countAddBtn');
  await page.waitForTimeout(300);

  const sent = calls.find((c) => c.action === 'auditCount');
  expect(sent.method).toBe('POST');
  expect(
    sent.contentType,
    `sent as "${sent.contentType}". application/json triggers a CORS preflight ` +
    `that Apps Script does not answer, so every write from the phone would fail.`
  ).toContain('text/plain');
});

// --- the answer comes from the server, not from local arithmetic -----------

test('the stored quantity comes back from the sheet, not computed here', async ({ page }) => {
  // The server is the only place a quantity lives. If the app did its own sum
  // it would drift the moment anybody else pulled from the same row.
  await stubBackend(page, withYard({
    auditCount: { status: 'ok', before: 40, after: 52, delta: 12, lastAudited: '2026-09-20', auditedBy: 'Matt' },
  }));
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 12);
  await page.click('#countAddBtn');
  await page.waitForTimeout(400);

  const stored = await page.evaluate(() => countItemById(1).qty);
  expect(
    stored,
    'the sheet said 52 even though 93 + 12 is 105 -- somebody else had moved it, ' +
    'and the server answer is the one that counts'
  ).toBe(52);
});

test('a refused count is shown as failed and changes nothing', async ({ page }) => {
  await stubBackend(page, withYard({
    auditCount: { error: 'item changed since that entry' },
  }));
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 12);
  await page.click('#countAddBtn');
  await page.waitForTimeout(400);

  const after = await page.evaluate(() => ({
    qty: countItemById(1).qty,
    entry: countEntries[0] ? { status: countEntries[0].status, error: countEntries[0].error } : null,
  }));

  expect(after.qty, 'a refusal must not move the local number either').toBe(93);
  expect(after.entry.status).toBe('failed');
  expect(after.entry.error).toContain('changed');
});

// --- undo ------------------------------------------------------------------

test('undo sends the value from before the entry and what it left behind', async ({ page }) => {
  const calls = await stubBackend(page, withYard({
    auditCount: { status: 'ok', before: 93, after: 12, delta: -81, lastAudited: '2026-09-20', auditedBy: 'Matt' },
    auditUndo: { status: 'ok', before: 12, after: 93, delta: 81 },
  }));
  await bootApp(page);
  await openCountOn(page, 1);
  await typeCount(page, 12);
  await page.click('#countReplaceBtn');
  await page.waitForTimeout(400);

  await page.evaluate(() => countUndoEntry(countEntries[0].seq));
  await page.waitForTimeout(400);

  const undo = calls.find((c) => c.action === 'auditUndo');
  expect(undo, 'the undo reached the backend').toBeTruthy();
  expect(
    undo.body.restore,
    'a delta cannot reverse a Replace -- undoing 93 to 12 means restoring 93'
  ).toBe(93);
  expect(undo.body.expect, 'and saying what the entry left, so the server can refuse a stale undo').toBe(12);
});

// --- the row while the save is in flight -----------------------------------
//
// Helena Maple, 9/29/26: the sheet saved 15 and the log read "0 → 15", but
// the phone's "This session" row read "0 → null". The reply was sound. The
// row was drawn while the POST was still out -- Apps Script takes 2-5 s, and
// a phone that loses signal after the server commits never gets the answer at
// all -- and a row with no answer yet printed the empty slot as the word
// "null". The unit was a red herring: it never travels, and the server reads
// it off the sheet only for the log line.

const HELENA = item({
  id: 89, name: 'Helena Maple', qty: 0, unit: '', category: 'NURSERY STOCK',
  lastAudited: '2026-09-29', auditedBy: 'Matt',
});

test('a row still saving never reads "null", and reads the sheet\'s answer once it lands', async ({ page }) => {
  let release;
  const held = new Promise((r) => { release = r; });
  const calls = await stubBackend(page, {
    getAll: { items: [HELENA] },
    // Replace with 15 on a row at 0: the server says 0 -> 15, delta 15.
    auditCount: () => held.then(() => ({
      status: 'ok', before: 0, after: 15, delta: 15, lastAudited: '2026-09-29', auditedBy: 'Matt',
    })),
  });
  await bootApp(page);
  await openCountOn(page, 89);
  await typeCount(page, 15);
  await page.click('#countReplaceBtn');

  // The click returns once countCommit has queued the entry and drawn the
  // row; the reply is still held, so this is the screen in the yard mid-save.
  const row = page.locator('.count-row').first();
  const status = await page.evaluate(() => countEntries[0] && countEntries[0].status);
  expect(status, 'the reply has not landed yet').toBe('pending');
  const inFlight = await row.textContent();
  expect(inFlight).toContain('Helena Maple');
  expect(inFlight, 'an answer that has not arrived is not the word "null"').not.toContain('null');
  expect(inFlight).not.toContain('undefined');
  await expect(row, 'the row is visibly still saving').toHaveClass(/pending/);

  release();
  await page.waitForFunction(() => countEntries[0] && countEntries[0].status === 'ok', null, { timeout: 5000 });

  const landed = await row.textContent();
  expect(landed, 'the sheet said 15, and that is what the row reads').toContain('0 → 15');
  expect(landed).not.toContain('null');
  await expect(row).not.toHaveClass(/pending/);
  expect(await page.evaluate(() => countItemById(89).qty)).toBe(15);

  // The wire. The unit is not on it, so an empty unit cannot reach this path.
  const sent = calls.filter((c) => c.action === 'auditCount');
  expect(sent.length).toBe(1);
  expect(sent[0].body.mode).toBe('replace');
  expect(sent[0].body.n).toBe(15);
  expect(String(sent[0].body.id)).toBe('89');
  expect(Object.keys(sent[0].body).sort(), 'action, id, mode, n and the token -- nothing else')
    .toEqual(['action', 'id', 'mode', 'n', 'token']);
});

// --- the audited date, as the sheet actually hands it back -----------------
//
// Count mode writes Last Audited as the string "2026-09-29". Sheets turns that
// into a date cell, so getAll hands it back as "2026-09-29T07:00:00.000Z" --
// item 89 Helena Maple and item 200 both read exactly that after the 9/29/26
// audits. The reply to the count itself still says "2026-09-29", so the row
// looked right in the yard and went wrong on the next reload: appending
// "T00:00:00" to the datetime form makes an Invalid Date, which read as
// "never counted" and pushed every audited plant into the Unverified filter.

test('a date the sheet hands back as a datetime still counts the days', async ({ page }) => {
  await stubBackend(page, { getAll: { items: [
    // Two counted on 9/29/26, one in each shape the app meets, and one never.
    item({ id: 89, name: 'Helena Maple', qty: 3, unit: '', lastAudited: '2026-09-29T07:00:00.000Z', auditedBy: 'Matt' }),
    item({ id: 200, name: 'Common Purple Lilac (Bailey)', qty: 12, lastAudited: '2026-09-29', auditedBy: 'Matt' }),
    item({ id: 2, name: 'Karl Foerster Reed Grass', qty: 65, lastAudited: '' }),
  ] } });
  // Freeze the clock at noon on 10/23/26. On paper: Sep 29 to Sep 30 is one
  // day, Sep 30 to Oct 23 is 23 more -- 24 days and a half, floored to 24.
  await page.clock.setFixedTime(new Date('2026-10-23T12:00:00'));
  await bootApp(page);

  // The main list's Unverified count: the grass was never counted, the other
  // two were counted 24 days ago, well inside 60.
  const unverified = await page.locator('#statStale').textContent();
  expect(unverified, 'one never counted; two counted 24 days ago are not unverified').toBe('1');

  await page.evaluate(() => openCount());
  const hitsFor = async (q) => {
    await page.fill('#countSearch', q);
    await page.locator('#countSearch').dispatchEvent('input');
    return {
      when: await page.locator('.count-hit .count-hit-qty').allTextContents(),
      stale: await page.locator('.count-hit .count-hit-qty.stale').count(),
    };
  };

  const maple = await hitsFor('Helena');
  expect(maple.when.length).toBe(1);
  expect(maple.when[0], 'the datetime shape reads 24 days, not never counted').toMatch(/· 24d$/);
  expect(maple.stale, '24 days is not stale').toBe(0);

  const lilac = await hitsFor('Lilac');
  expect(lilac.when[0], 'the plain date shape, same day, same answer').toMatch(/· 24d$/);
  expect(lilac.stale).toBe(0);

  const grass = await hitsFor('Karl');
  expect(grass.when[0], 'a blank stamp still reads never counted').toContain('never counted');
  expect(grass.stale, 'and never counted is stale').toBe(1);
});
