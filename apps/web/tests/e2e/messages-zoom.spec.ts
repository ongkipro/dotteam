import { appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { OWNER_PERSONA, userIdOf } from "./helpers/session-personas";
import { captureEvidenceScreenshot } from "./helpers/ui-gate-snapshot";
import { addTeamMember, commandHeaders, createTeam, shortId } from "./member-admin-fixture";
import { invite, openRoom, post, signIn, withApi } from "./messages-fixture";

// REPAIR-MESSAGES-ZOOM: at 200% zoom of 1366 x 768 the room and its thread fit
// between the shell header and the fixed tab bar. The composer and Send are
// visible and take a tap, the stream keeps room to read, the last message can
// be scrolled to inside the stream, the retained-history disclosure is whole,
// and the page itself does not scroll: no hidden text of a row lengthens it.
// The rules for short screens apply strictly below 30rem of height; taller
// screens keep their padding, gaps and two lines of name.

const ZOOMED = { width: 683, height: 384 } as const;
const PHONE = { width: 390, height: 664 } as const;
/** Not below 30rem of height, so the short-height rule stays off: the layout of before. 480 px is exactly 30rem. */
const TALLER = [
  { width: 854, height: 480 },
  PHONE,
  { width: 1366, height: 768 },
] as const;
/** How long one read of a control in the ring check may wait. */
const QUICK_MS = 5_000;
/** On arrival, and with a draft of two lines. */
const STREAM_MIN_PX = { arrival: 60, twoLines: 44 } as const;
/** Boxes of each check, one JSON line each, and screenshots: written only on request. */
const BOXES_FILE = process.env.MESSAGES_ZOOM_BOXES;
const SHOTS_DIR = process.env.MESSAGES_ZOOM_SHOTS;
const TOKEN = shortId();
const CHANNEL = `Studio ${TOKEN} with a name long enough to need a second line on every small phone`;
const LAST = `The last message ${TOKEN}.`;
const LAST_REPLY = `Reply 4 ${TOKEN}.`;

let fixture: { roomId: string; rootId: string; reader: Awaited<ReturnType<typeof invite>> };

test.beforeAll(async () => {
  fixture = await withApi(OWNER_PERSONA, async (owner) => {
    const reader = await invite(owner, "director", "Rina Reader");
    let team = await createTeam(owner, `Zoom ${TOKEN}`);
    team = await addTeamMember(owner, team, await withApi(reader, userIdOf));
    return withApi(reader, async (api) => {
      const room = await openRoom(api, { kind: "team", teamId: team.id, name: CHANNEL });
      const rootId = await post(api, room.id, `A thread to answer ${TOKEN}.`);
      for (let index = 0; index < 4; index += 1) await post(api, room.id, `Reply ${index + 1} ${TOKEN}.`, rootId);
      for (let index = 0; index < 11; index += 1) {
        const id = await post(api, room.id, `Message ${index + 1} of the day, ${TOKEN}.`);
        // Saved, so the Saved list is longer than its screen too.
        const saved = await api.put(`/api/v1/messages/${id}/save`, { headers: commandHeaders() });
        expect(saved.status(), await saved.text()).toBe(200);
      }
      await post(api, room.id, LAST);
      return { roomId: room.id, rootId, reader };
    });
  });
});

const PLACES = [
  { where: "room", url: () => `/app/messages/${fixture.roomId}`, pane: "section[data-room-state=open]", last: LAST },
  { where: "thread", url: () => `/app/messages/${fixture.roomId}?thread=${fixture.rootId}`, pane: "[data-slot=thread-pane][data-thread-state=open]", last: LAST_REPLY },
] as const;

/** The layout of the screen, and what lies at the centre of `target`. */
async function layout(target: Locator) {
  return target.evaluate((element) => {
    const rect = (found: Element | null) => {
      if (found === null) return null;
      const { x, y, width, height } = found.getBoundingClientRect();
      return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    };
    const visible = (selector: string) =>
      [...document.querySelectorAll(selector)].find((found) => found.getBoundingClientRect().height > 0 && found.checkVisibility({ visibilityProperty: true })) ?? null;
    const own = element.getBoundingClientRect();
    const top = document.elementFromPoint(own.x + own.width / 2, own.y + own.height / 2);
    const slot = top?.closest("[data-slot]")?.getAttribute("data-slot");
    const disclosure = visible("[data-slot=retained-history]");
    const disclosureBox = disclosure?.getBoundingClientRect();
    const disclosureTop = disclosureBox ? document.elementFromPoint(disclosureBox.x + disclosureBox.width / 2, disclosureBox.y + disclosureBox.height / 2) : null;
    const streamElement = visible("[data-slot=thread-pane] [data-slot=message-stream]") ?? visible("[data-slot=message-stream]");
    /** What the short-screen rules change, as the browser computed it. */
    const style = (found: Element | null | undefined) => {
      if (!found) return null;
      const computed = getComputedStyle(found);
      return { paddingTop: computed.paddingTop, paddingBottom: computed.paddingBottom, rowGap: computed.rowGap, lineClamp: computed.webkitLineClamp, height: Math.round(found.getBoundingClientRect().height) };
    };
    const roomHeader = visible("[data-slot=room-header]");
    const threadHeader = visible("[data-slot=thread-header]");
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      page: { scrollHeight: document.documentElement.scrollHeight, scrollWidth: document.documentElement.scrollWidth },
      target: rect(element),
      atCentre: top !== null && element.contains(top) ? "the target" : top === null ? "nothing" : `${top.tagName.toLowerCase()}${slot ? ` in [data-slot=${slot}]` : ""}`,
      header: rect(document.querySelector("header")),
      main: rect(document.querySelector("main")),
      roomHeader: rect(visible("[data-slot=room-header]")),
      threadHeader: rect(visible("[data-slot=thread-header]")),
      disclosure: rect(disclosure),
      disclosureClipped: disclosure === null ? null : disclosure.scrollHeight > disclosure.clientHeight || disclosure.scrollWidth > disclosure.clientWidth,
      disclosureCovered: disclosure === null ? null : disclosureTop === null || !disclosure.contains(disclosureTop),
      stream: rect(streamElement),
      rules: {
        roomHeader: style(roomHeader),
        roomTitle: style(roomHeader?.querySelector("h1")),
        threadHeader: style(threadHeader),
        threadRoomName: style(threadHeader?.querySelector("p")),
        streamContent: style(streamElement?.firstElementChild),
      },
      composer: rect([...document.querySelectorAll("[data-slot=message-composer]")].filter((found) => found.checkVisibility({ visibilityProperty: true })).at(-1) ?? null),
      tabBar: rect(document.querySelector("[data-slot=mobile-tab-bar]")),
      /** Absolute elements below the screen: what lengthens the page when it scrolls. */
      beyond: [...document.querySelectorAll("body *")]
        .filter((found) => getComputedStyle(found).position === "absolute" && found.getBoundingClientRect().bottom > window.innerHeight + 1)
        .slice(0, 5)
        .map((found) => `${found.tagName.toLowerCase()}.${String(found.getAttribute("class")).slice(0, 40)} bottom ${Math.round(found.getBoundingClientRect().bottom)} in ${found.parentElement?.closest("[data-slot]")?.getAttribute("data-slot") ?? "?"}`),
    };
  });
}
type Layout = Awaited<ReturnType<typeof layout>>;

function record(label: string, measured: object): void {
  if (BOXES_FILE) appendFileSync(BOXES_FILE, `${JSON.stringify({ label, ...measured })}\n`);
}

/** Whole, on top at its centre, and between the shell header and the tab bar. Soft, so a run records every box. */
async function expectFree(target: Locator, label: string): Promise<Layout> {
  const measured = await layout(target);
  record(label, measured);
  const said = `${label}: ${JSON.stringify(measured)}`;
  expect.soft(measured.atCentre, said).toBe("the target");
  expect.soft(measured.target!.y, said).toBeGreaterThanOrEqual(measured.header?.height ?? 0);
  expect.soft(measured.target!.y + measured.target!.height, said).toBeLessThanOrEqual(measured.tabBar?.y ?? measured.viewport.height);
  return measured;
}

/**
 * The page does not scroll in either direction. In a room the disclosure of the
 * channel is there, whole, uncovered and on screen; a thread over the room may lack it.
 */
function expectScreen(measured: Layout, label: string, where: "room" | "thread"): void {
  const said = `${label}: ${JSON.stringify(measured)}`;
  expect.soft(measured.page.scrollHeight, `${said} (page scrolls)`).toBeLessThanOrEqual(measured.viewport.height);
  expect.soft(measured.page.scrollWidth, `${said} (page scrolls sideways)`).toBeLessThanOrEqual(measured.viewport.width);
  if (where === "thread" && measured.disclosure === null) return;
  expect.soft(measured.disclosure, `${said} (no disclosure)`).not.toBeNull();
  if (measured.disclosure === null) return;
  expect.soft(measured.disclosureClipped, `${said} (disclosure clipped)`).toBe(false);
  expect.soft(measured.disclosureCovered, `${said} (disclosure covered)`).toBe(false);
  expect.soft(measured.disclosure.y, said).toBeGreaterThanOrEqual(measured.header?.height ?? 0);
  expect.soft(measured.disclosure.y + measured.disclosure.height, said).toBeLessThanOrEqual(measured.tabBar?.y ?? measured.viewport.height);
}

/** Below 30rem of height the headers lose their vertical padding, gap and second line of name, and the stream most of its bottom padding; above it nothing changes. */
function expectRules(measured: Layout, label: string, short: boolean, where: "room" | "thread"): void {
  const said = `${label}: ${JSON.stringify(measured.rules)}`;
  const { roomHeader, roomTitle, threadHeader, threadRoomName, streamContent } = measured.rules;
  const [header, title] = where === "room" ? [roomHeader, roomTitle] : [threadHeader, threadRoomName];
  expect.soft(header, `${said} (no ${where} header)`).not.toBeNull();
  expect.soft(title, `${said} (no ${where} name)`).not.toBeNull();
  expect.soft(header, said).toMatchObject(short ? { paddingTop: "0px", paddingBottom: "0px", rowGap: "0px" } : { paddingTop: "8px", paddingBottom: "8px", rowGap: "4px" });
  expect.soft(title?.lineClamp, said).toBe(short ? "1" : "2");
  expect.soft(streamContent?.paddingBottom, said).toBe(short ? "4px" : "16px");
}

/**
 * Gives `control` keyboard focus and measures its focus ring from the computed
 * style. A ring counts only with a visible colour and a width of at least 2 px:
 * a box-shadow spread (outside, or inside when `inset`) or an outline width.
 * Placeholder layers (transparent) and elevation (spread under 2 px) do not.
 * The outer extent must lie inside `area` (within its border), inside every
 * clipping ancestor, below the sticky page header and above the tab bar.
 */
/** With `inside`, every counted ring must be inset: the short-screen rule really reaches the computed shadow. */
async function expectRing(page: Page, control: Locator, area: Locator, label: string, inside = false): Promise<void> {
  // Each read of a locator has a short time of its own, so a missing control fails at once with its label.
  const quick = { timeout: QUICK_MS };
  await expect(control, `${label}: the control`).toBeVisible(quick);
  await expect(area, `${label}: its area`).toBeVisible(quick);
  const scrollTop = () => control.evaluate((element) => element.closest("[data-slot=message-stream]")?.scrollTop ?? null, undefined, quick);
  const before = await scrollTop();
  await control.focus(quick);
  // Back and forth by keyboard, so the browser draws the ring as for a keyboard user. If that
  // scrolls the stream, the ring is measured where the person ends up, which is what they see.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(control, `${label}: focused`).toBeFocused(quick);
  const after = await scrollTop();
  // A transition of the ring (`transition-all` on the buttons) ends before it is measured: the ring as it stays.
  await control.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)).then(() => undefined), undefined, quick);
  const measured = await control.evaluate((element, areaElement) => {
    const tenth = (value: number) => Math.round(value * 10) / 10;
    const style = getComputedStyle(element);
    const paint = document.createElement("canvas").getContext("2d")!;
    const visible = (colour: string) => {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = colour;
      paint.fillRect(0, 0, 1, 1);
      return paint.getImageData(0, 0, 1, 1).data[3]! > 0;
    };
    const rings = (style.boxShadow === "none" ? [] : style.boxShadow.split(/,(?![^(]*\))/))
      .map((shadow) => ({
        inset: /\binset\b/.test(shadow),
        spread: [...shadow.matchAll(/(-?[\d.]+)px/g)].map((found) => Number(found[1]))[3] ?? 0,
        colour: shadow.replace(/-?[\d.]+px|\binset\b/g, "").trim(),
      }))
      .filter((ring) => ring.spread >= 2 && visible(ring.colour));
    const outline = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2 && visible(style.outlineColor);
    const extent = Math.max(0, ...rings.filter((ring) => !ring.inset).map((ring) => ring.spread), outline ? Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset) : 0);
    const box = (found: Element, within: boolean) => {
      const rect = found.getBoundingClientRect();
      const edge = getComputedStyle(found);
      const width = (side: string) => (within ? Number.parseFloat(edge.getPropertyValue(`border-${side}-width`)) : 0);
      return { top: tenth(rect.top + width("top")), bottom: tenth(rect.bottom - width("bottom")), left: tenth(rect.left + width("left")), right: tenth(rect.right - width("right")) };
    };
    const own = box(element, false);
    const clips: (ReturnType<typeof box> & { slot: string })[] = [];
    for (let up = element.parentElement; up !== null; up = up.parentElement) {
      const overflow = getComputedStyle(up);
      if (overflow.overflowX !== "visible" || overflow.overflowY !== "visible") clips.push({ slot: up.getAttribute("data-slot") ?? up.tagName.toLowerCase(), ...box(up, true) });
    }
    return {
      focusVisible: element.matches(":focus-visible"),
      boxShadow: style.boxShadow,
      outlineStyle: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
      rings,
      outline,
      extent,
      ring: { top: tenth(own.top - extent), bottom: tenth(own.bottom + extent), left: tenth(own.left - extent), right: tenth(own.right + extent) },
      area: areaElement === null ? null : box(areaElement as Element, true),
      clips,
      pageHeaderBottom: tenth(document.querySelector("header")?.getBoundingClientRect().bottom ?? 0),
      tabBarTop: tenth(document.querySelector("[data-slot=mobile-tab-bar]")?.getBoundingClientRect().top ?? window.innerHeight),
    };
  }, await area.elementHandle(quick), quick);
  record(`${label} focus ring`, { scrollTop: { before, after }, ...measured });
  const said = `${label} focus ring (scrollTop ${before} -> ${after}): ${JSON.stringify(measured)}`;
  expect.soft(measured.focusVisible, said).toBe(true);
  expect.soft(measured.rings.length > 0 || measured.outline, `${said} (no ring drawn)`).toBe(true);
  if (inside) expect.soft(measured.rings.every((ring) => ring.inset) && !measured.outline, `${said} (ring not inset)`).toBe(true);
  const { ring } = measured;
  for (const [what, bounds] of [["its area", measured.area], ...measured.clips.map((clip) => [`clipped by ${clip.slot}`, clip] as const)] as const) {
    expect.soft(bounds, `${said} (${what})`).not.toBeNull();
    if (bounds === null) continue;
    expect.soft(ring.top, `${said} (top, ${what})`).toBeGreaterThanOrEqual(bounds.top);
    expect.soft(ring.bottom, `${said} (bottom, ${what})`).toBeLessThanOrEqual(bounds.bottom);
    expect.soft(ring.left, `${said} (left, ${what})`).toBeGreaterThanOrEqual(bounds.left);
    expect.soft(ring.right, `${said} (right, ${what})`).toBeLessThanOrEqual(bounds.right);
  }
  expect.soft(ring.top, `${said} (under the page header)`).toBeGreaterThanOrEqual(measured.pageHeaderBottom);
  expect.soft(ring.bottom, `${said} (under the tab bar)`).toBeLessThanOrEqual(measured.tabBarTop);
  await shoot(page, `${label}-focus`);
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR) await captureEvidenceScreenshot(page, path.join(SHOTS_DIR, `${name.replace(/[^A-Za-z0-9.]+/g, "-")}.png`), { fullPage: false });
}

/** Opens `place`, writes two lines, checks field, Send and the last message, and leaves no draft. */
async function walk(page: Page, place: (typeof PLACES)[number], label: string, streamMin: typeof STREAM_MIN_PX | null) {
  const short = streamMin !== null;
  await page.goto(place.url());
  await expect(page.locator(place.pane)).toBeVisible();
  const stream = page.locator(`${place.where === "thread" ? "[data-slot=thread-pane] " : ""}[data-slot=message-stream]:visible`).first();
  const last = stream.getByText(place.last, { exact: true });
  // The history is there before anything is measured.
  await expect(last).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  const composer = page.locator("[data-slot=message-composer]:visible").last();
  const field = composer.getByRole("textbox");
  const arrival = await expectFree(field, `${label} field on arrival`);
  expectScreen(arrival, `${label} on arrival`, place.where);
  expectRules(arrival, `${label} on arrival`, short, place.where);
  if (streamMin) expect.soft(arrival.stream!.height, `${label} stream on arrival`).toBeGreaterThanOrEqual(streamMin.arrival);
  await shoot(page, `${label}-arrival`);

  await field.focus();
  await field.pressSequentially("First line of a draft");
  await page.keyboard.press("Shift+Enter");
  await field.pressSequentially("and its second line");
  // The field has grown to its two lines.
  await expect.poll(async () => (await field.boundingBox())?.height ?? 0).toBeGreaterThan(arrival.target!.height + 10);
  const send = composer.getByRole("button", { name: "Send" });
  await expect(send).toBeEnabled();
  await expectFree(field, `${label} field with two lines`);
  const drafted = await expectFree(send, `${label} Send`);
  expectScreen(drafted, `${label} with two lines`, place.where);
  if (streamMin) expect.soft(drafted.stream!.height, `${label} stream with two lines`).toBeGreaterThanOrEqual(streamMin.twoLines);

  await stream.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect(last).toBeVisible();
  const end = await expectFree(last, `${label} last message`);
  // Whole inside its stream, not cut by the header above or the composer below.
  const said = `${label} last message inside the stream: ${JSON.stringify(end)}`;
  expect.soft(end.target!.y, said).toBeGreaterThanOrEqual(end.stream!.y);
  expect.soft(end.target!.y + end.target!.height, said).toBeLessThanOrEqual(end.stream!.y + end.stream!.height);
  // So is its whole row, with the actions of the message.
  const row = await last.locator("xpath=ancestor::article[1]").boundingBox();
  expect.soft(row, said).not.toBeNull();
  if (row) {
    expect.soft(row.y, `${said} (row ${JSON.stringify(row)})`).toBeGreaterThanOrEqual(end.stream!.y);
    expect.soft(row.y + row.height, `${said} (row ${JSON.stringify(row)})`).toBeLessThanOrEqual(end.stream!.y + end.stream!.height);
  }
  expectScreen(end, `${label} at the end`, place.where);
  await shoot(page, `${label}-two-lines`);

  // Each focus ring whole: the actions of the last message in the stream and, where the
  // short-screen rule takes the padding of the header, the controls of the header.
  // `has` is matched inside each row, so its locator starts at the page and not at the stream.
  await expectRing(page, stream.locator("article").filter({ has: page.getByText(place.last, { exact: true }) }).getByRole("button", { name: /^Actions for the message/ }), stream, `${label} message actions`, short);
  for (const [name, control] of [["field", field], ["Send", send]] as const) await expectRing(page, control, composer, `${label} ${name}`);
  const header = page.locator(`[data-slot=${place.where}-header]:visible`);
  const controls = header.locator("a:visible, button:visible");
  if (short) expect.soft(await controls.count(), `${label} header controls`).toBeGreaterThan(0);
  for (let index = 0; short && index < (await controls.count()); index += 1) {
    const control = controls.nth(index);
    const name = (await control.getAttribute("aria-label")) ?? (await control.innerText()).trim();
    await expectRing(page, control, header, `${label} ${name}`, true);
  }
  await field.fill("");
}

test("683 x 384 (200% zoom): room and thread fit above the tab bar, with room to read", async ({ page }) => {
  await page.setViewportSize(ZOOMED);
  await signIn(page.context(), fixture.reader);
  for (const place of PLACES) await walk(page, place, `zoom-${place.where}`, STREAM_MIN_PX);
});

test("Saved at 683 x 384 and 390 x 664: a long list scrolls inside its pane, never the page", async ({ page }) => {
  await signIn(page.context(), fixture.reader);
  for (const viewport of [ZOOMED, PHONE]) {
    await page.setViewportSize(viewport);
    await page.goto("/app/messages/saved");
    const list = page.getByRole("list", { name: "Saved messages" });
    await expect(list.locator("li")).toHaveCount(11);
    const measured = await layout(list);
    record(`saved ${viewport.width}x${viewport.height}`, measured);
    expect.soft(measured.page.scrollHeight, `saved at ${viewport.width} px: ${JSON.stringify(measured)}`).toBeLessThanOrEqual(viewport.height);
  }
});

for (const viewport of TALLER) {
  test(`${viewport.width} x ${viewport.height}: room and thread as before`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await signIn(page.context(), fixture.reader);
    for (const place of PLACES) await walk(page, place, `${viewport.width}x${viewport.height}-${place.where}`, null);
    if (viewport.width === 390) {
      // The long name of the channel keeps its two lines on a phone.
      await page.goto(`/app/messages/${fixture.roomId}`);
      await expect(page.locator("[data-slot=room-header] h1")).toHaveText(CHANNEL);
      await page.evaluate(() => document.fonts.ready);
      expect(((await page.locator("[data-slot=room-header] h1").boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(2 * 24);
    }
  });
}
