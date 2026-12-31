import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { pageLooksBlank } from "../src/lib/pages";
import { acceptDate } from "../src/lib/validate";
import { confirmPassportPages, createCheck, prepareNextPage, readNextPage } from "../src/lib/store";
import { sql } from "../src/lib/db";

test("a near-blank page is not pre-selected", async () => {
  const blank = await sharp({ create: { width: 80, height: 100, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  const inked = await sharp({ create: { width: 80, height: 100, channels: 3, background: "#ffffff" } })
    .composite([{ input: await sharp({ create: { width: 40, height: 40, channels: 3, background: "#224466" } }).png().toBuffer(), left: 10, top: 10 }])
    .jpeg()
    .toBuffer();
  assert.equal(await pageLooksBlank(blank), true);
  assert.equal(await pageLooksBlank(inked), false);
});

test("passport pages stay unread until the picked pages are confirmed", async () => {
  const check = await createCheck({ stage: "production", title: "Pick", destination: "AE", sub: "user:dev", name: "Dev Viewer" });
  const jpeg = await sharp({ create: { width: 60, height: 80, channels: 3, background: "#335577" } }).jpeg().toBuffer();
  await sql(
    `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, page_count)
     values ($1,$2,'passport','passport.jpg','image/jpeg',$3,$4,'preparing',1)`,
    [`${check.id}-passport`, check.id, jpeg.length, jpeg],
  );
  let guard = 0;
  while (guard < 5) {
    guard += 1;
    const step = await prepareNextPage(check.id, "production");
    if (step.done) break;
  }
  const held = await sql<{ id: string; read_status: string; pick_suggested: boolean | null }>(
    `select id, read_status, pick_suggested from pages where check_id = $1`,
    [check.id],
  );
  assert.equal(held[0]?.read_status, "hold");
  assert.equal(held[0]?.pick_suggested, true);
  const before = await readNextPage(check.id, "production");
  assert.equal(before.done, true);
  const still = await sql<{ read_status: string }>(`select read_status from pages where check_id = $1`, [check.id]);
  assert.equal(still[0]?.read_status, "hold");
  await confirmPassportPages(check.id, "production", [held[0].id]);
  const ready = await sql<{ read_status: string }>(`select read_status from pages where id = $1`, [held[0].id]);
  assert.equal(ready[0]?.read_status, "pending");
});

test("a two-digit year is expanded to 20yy", () => {
  assert.deepEqual(acceptDate("14/12/26"), { value: "14/12/2026", unread: false });
  assert.deepEqual(acceptDate("01/12/27"), { value: "01/12/2027", unread: false });
});
