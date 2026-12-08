import { createPairingCameraHandoff } from "../../apps/extension/src/pairingCameraHandoff";

function browserFixture() {
  const entries: Record<string, unknown> = {};
  let tail: Promise<unknown> = Promise.resolve();
  const createPage = jest.fn<Promise<number>, []>(async () => 71);
  const activatePage = jest.fn<Promise<void>, [number]>(async () => {});
  const closePage = jest.fn<Promise<void>, [number]>(async () => {});
  const browser = createPairingCameraHandoff({
    storage: {
      get: async () => ({ ...entries }),
      set: async (value) => {
        Object.assign(entries, value);
      },
      remove: async (key: string) => {
        delete entries[key];
      },
    },
    serialize<T>(operation: () => Promise<T>) {
      const result = tail.then(operation);
      tail = result.catch(() => undefined);
      return result;
    },
    createPage,
    activatePage,
    closePage,
  });
  return { browser, createPage, activatePage, closePage, entries };
}

it("delivers the exact popup draft to the newly activated tab only once", async () => {
  const { browser, activatePage, entries } = browserFixture();
  const intent = { identityId: "local", draft: "  a partially typed target\n" };
  expect(await browser.open(intent, new AbortController().signal)).toBe(
    "opened"
  );
  expect(activatePage).toHaveBeenCalledWith(71);
  const claim = await Promise.all([
    browser.claim(72),
    browser.claim(71),
    browser.claim(71),
  ]);
  expect(claim).toEqual([undefined, intent, undefined]);
  expect(entries).toEqual({});
});

it("lets the activated page claim the draft before popup activation returns", async () => {
  const { browser, activatePage } = browserFixture();
  const intent = { identityId: "local", draft: "in-flight draft" };
  activatePage.mockImplementationOnce(async (tabId) => {
    expect(await browser.claim(tabId)).toEqual(intent);
  });
  expect(await browser.open(intent, new AbortController().signal)).toBe(
    "opened"
  );
});

it("retires a refused tab activation and closes the unused tab", async () => {
  const { browser, createPage, activatePage, closePage, entries } =
    browserFixture();
  const draft = { identityId: "local", draft: "unfinished target" };
  activatePage.mockRejectedValueOnce(new Error("Tab could not be activated"));
  const controller = new AbortController();
  await expect(browser.open(draft, controller.signal)).rejects.toThrow();
  expect(await browser.claim(71)).toBeUndefined();
  expect(entries).toEqual({});
  expect(closePage).toHaveBeenCalledWith(71);
  controller.abort();
  expect(await browser.open(draft, controller.signal)).toBe("cancelled");
  expect(createPage).toHaveBeenCalledTimes(1);
});

it("keeps the first pending popup draft when a second popup tries to open before the first claim", async () => {
  const { browser, createPage, activatePage } = browserFixture();
  createPage.mockResolvedValueOnce(71).mockResolvedValueOnce(72);
  const first = { identityId: "local", draft: "first target" };
  const second = { identityId: "local", draft: "second target" };
  const signal = new AbortController().signal;

  await browser.open(first, signal);
  expect(await browser.open(second, signal)).toBe("busy");
  expect(activatePage).toHaveBeenCalledTimes(1);
  expect(await browser.claim(71)).toEqual(first);

  await browser.open(second, signal);
  expect(await browser.claim(72)).toEqual(second);
});
