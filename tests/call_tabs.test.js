const test = require("node:test");
const assert = require("node:assert/strict");
const { flushAll, createBrowser, createEnv, startCall, initCall, element, advance, notice, status } = require("./call_harness.js");

const BUSY = "Un appel est déjà en cours dans un autre onglet. Raccroche là-bas, puis rappelle.";

// Time goes by for both tabs.
async function pass(tabs, ms) {
  for (let done = 0; done < ms; done += 500) {
    for (const tab of tabs) advance(tab.world, 500);
    await flushAll(2);
  }
}

async function callAgain(tab) {
  element(tab, "call-start").click();
  await flushAll(30);
  return tab.api.active();
}

for (const [name, locks] of [["with the locks of the browser", true], ["in a browser without locks", false]]) {
  const twoTabs = () => {
    const browser = createBrowser({ locks });
    return [createEnv({ browser }), createEnv({ browser })];
  };

  test(`a second tab does not open a second call, ${name}`, async () => {
    const [first, second] = twoTabs();
    assert.equal(await startCall(first), true);
    await pass([first, second], 20000);
    assert.equal(await startCall(second), false);
    assert.equal(notice(second), BUSY);
    assert.equal(status(second), "Prêt");
    assert.equal(second.world.streams.length, 0, "its microphone was never asked for");
    assert.equal(second.world.contexts.every((context) => context.state === "closed"), true);
    assert.equal(first.api.active(), true, "the call goes on in the first one");
    first.api.hangup();
    await flushAll();
    assert.equal(await callAgain(second), true);
    assert.equal(await callAgain(first), false);
    assert.equal(notice(first), BUSY);
  });

  test(`a tab that closes, or whose call does not start, leaves the line free, ${name}`, async () => {
    const [first, second] = twoTabs();
    await startCall(first);
    first.fire("pagehide");
    await flushAll();
    second.world.mic.error = new DOMException("Permission denied", "NotAllowedError");
    assert.equal(await startCall(second), false);
    assert.match(notice(second), /Micro refusé/);
    assert.equal(await callAgain(first), true);
  });

  test(`hanging up while the browser asks for the microphone leaves the line free, ${name}`, async () => {
    const [first, second] = twoTabs();
    let answer;
    first.world.mic.prompt = new Promise((resolve) => { answer = resolve; });
    initCall(first);
    first.api.open();
    await flushAll(30);
    assert.equal(await startCall(second), false, "the line is taken before the microphone");
    assert.equal(notice(second), BUSY);
    element(first, "call-hangup").click();
    await flushAll();
    first.world.mic.prompt = null;
    assert.equal(await callAgain(first), true, "the same tab can call at once");
    answer();
    await flushAll(30);
    assert.equal(first.api.active(), true);
    assert.equal(first.world.streams.filter(({ track }) => !track.stopped).length, 1);
    assert.equal(await callAgain(second), false, "the first try did not give back the line of the second");
  });
}

test("hanging up before the browser gives the line does not keep it", async () => {
  const browser = createBrowser();
  const { request } = browser.locks;
  let give;
  const slow = new Promise((resolve) => { give = resolve; });
  browser.locks.request = async (...args) => { await slow; return request(...args); };
  const [first, second] = [createEnv({ browser }), createEnv({ browser })];
  initCall(first);
  first.api.open();
  await flushAll(30);
  element(first, "call-hangup").click();
  give();
  await flushAll(30);
  assert.equal(first.world.streams.length, 0);
  assert.equal(await startCall(second), true);
});

test("in a browser without locks, a tab that crashed does not hold the line for long", async () => {
  const browser = createBrowser({ locks: false });
  const [crashed, second] = [createEnv({ browser }), createEnv({ browser })];
  await startCall(crashed);
  assert.equal(await startCall(second), false);
  await pass([second], 6000); // time only goes by for the tab that is left
  assert.equal(await callAgain(second), true);
});

test("a browser that refuses its locks and its storage does not prevent the call", async () => {
  const refuse = () => { throw new DOMException("The request was denied.", "SecurityError"); };
  for (const locks of [{ request: async () => refuse() }, undefined]) {
    const env = createEnv({ browser: { locks, localStorage: { getItem: refuse, setItem: refuse, removeItem: refuse } } });
    assert.equal(await startCall(env), true);
    env.api.hangup();
    assert.equal(notice(env), "Appel terminé. Micro fermé.");
  }
});
