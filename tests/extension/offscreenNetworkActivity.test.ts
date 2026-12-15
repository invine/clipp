import { createOffscreenNetworkActivity } from "../../apps/extension/src/offscreenNetworkActivity";

afterEach(() => jest.useRealTimers());

it("keeps an inactive offscreen document available, then returns to quiet after explicit activity", () => {
  jest.useFakeTimers();
  const browser = new EventTarget();
  const document = new EventTarget();
  const observe = jest.fn();
  const activity = createOffscreenNetworkActivity({
    browser,
    document,
    isOnline: () => true,
    onChange: observe,
  });
  activity.start();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(observe.mock.calls).toEqual([["quiet"]]);

  expect(activity.markUse()).toBe(true);
  jest.advanceTimersByTime(20_000);
  expect(activity.markUse()).toBe(false);
  jest.advanceTimersByTime(20_000);
  expect(observe.mock.calls).toEqual([["quiet"], ["active"]]);
  jest.advanceTimersByTime(10_000);
  expect(observe.mock.calls).toEqual([["quiet"], ["active"], ["quiet"]]);
  activity.stop();
});

it("honors offline and freeze signals, rechecks on resume or use, and coalesces repeats", () => {
  jest.useFakeTimers();
  let online = false;
  const browser = new EventTarget();
  const document = new EventTarget();
  const observe = jest.fn();
  const activity = createOffscreenNetworkActivity({
    browser,
    document,
    isOnline: () => online,
    onChange: observe,
  });
  activity.start();
  expect(activity.markUse()).toBe(false);
  browser.dispatchEvent(new Event("offline"));
  document.dispatchEvent(new Event("freeze"));
  online = true;
  browser.dispatchEvent(new Event("online"));
  expect(observe.mock.calls).toEqual([["offline"], ["suspended"]]);
  document.dispatchEvent(new Event("resume"));
  browser.dispatchEvent(new Event("online"));
  expect(observe.mock.calls).toEqual([["offline"], ["suspended"], ["active"]]);

  online = false;
  browser.dispatchEvent(new Event("offline"));
  online = true;
  expect(activity.markUse()).toBe(true);
  expect(observe.mock.calls.slice(-2)).toEqual([["offline"], ["active"]]);
  activity.stop();
  browser.dispatchEvent(new Event("offline"));
  jest.advanceTimersByTime(60_000);
  expect(observe.mock.calls.at(-1)).toEqual(["active"]);
});
