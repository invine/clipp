let mockPermission: unknown = "granted";
let mockAvailability: unknown = "available";
jest.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android" },
  registerPlugin: () => ({
    getCameraAvailability: async () => {
      if (mockAvailability instanceof Error) throw mockAvailability;
      return { state: mockAvailability };
    },
    getCameraPermission: async () => {
      if (mockPermission instanceof Error) throw mockPermission;
      return { state: mockPermission };
    },
  }),
}));
import { createAndroidBackgroundNative } from "../../apps/android/src/backgroundContinuityNative";

it.each(["granted", "denied", "unknown"] as const)(
  "passively reports the OS %s camera permission state",
  async (state) => {
    mockPermission = state;
    expect(await createAndroidBackgroundNative().cameraPermission!()).toBe(
      state
    );
  }
);
it.each(["unrecognized", null, new Error("native service unavailable")])(
  "an unavailable/malformed native camera check stays unknown",
  async (state) => {
    mockPermission = state;
    expect(await createAndroidBackgroundNative().cameraPermission!()).toBe(
      "unknown"
    );
  }
);

it.each([
  ["available", "denied", "available"],
  ["absent", "granted", "absent"],
  [null, "granted", "unknown"],
  [new Error("native camera service unavailable"), "denied", "unknown"],
])(
  "projects physical camera state %s independently of permission %s",
  async (camera, permission, expected) => {
    mockAvailability = camera;
    mockPermission = permission;
    const native = createAndroidBackgroundNative();
    expect(await native.cameraAvailability!()).toBe(expected);
    expect(await native.cameraPermission!()).toBe(permission);
  }
);
