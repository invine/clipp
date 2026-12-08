import type {
  PairingSubmissionReceipt,
  PairingSubmissionResult,
} from "../../core/pairing/results";

export type PairingSubmissionSnapshot = {
  raw: string;
  pending: boolean;
  result: PairingSubmissionResult | null;
  tracked: { receipt: PairingSubmissionReceipt; viewing: boolean } | null;
};

type PairingSubmissionState = PairingSubmissionSnapshot & {
  draftVersion: number;
  generation: number;
};

type PairingSubmissionEvent =
  | { type: "change"; raw: string }
  | { type: "discard" | "retire" }
  | { type: "show-receipt" | "hide-receipt" | "clear-receipt" }
  | { type: "empty" }
  | { type: "started" }
  | {
      type: "finished";
      generation: number;
      draftVersion: number;
      draftOnSuccess: string;
      draftOnFailure: string;
      result: PairingSubmissionResult;
    };

const initialState: PairingSubmissionState = {
  raw: "",
  pending: false,
  result: null,
  tracked: null,
  draftVersion: 0,
  generation: 0,
};

/** Pure Pairing submission transitions; runtime work is performed by the task. */
function reducePairingSubmission(
  state: PairingSubmissionState,
  event: PairingSubmissionEvent
): PairingSubmissionState {
  switch (event.type) {
    case "change":
      return {
        ...state,
        raw: event.raw,
        draftVersion: state.draftVersion + 1,
        result: null,
        tracked: state.tracked && { ...state.tracked, viewing: false },
      };
    case "show-receipt":
    case "hide-receipt":
      if (!state.tracked) return state;
      return {
        ...state,
        tracked: { ...state.tracked, viewing: event.type === "show-receipt" },
      };
    case "clear-receipt":
      return { ...state, tracked: null };
    case "discard":
    case "retire":
      return {
        ...initialState,
        raw: event.type === "retire" ? state.raw : "",
        draftVersion: state.draftVersion + 1,
        generation: state.generation + 1,
      };
    case "empty":
      return {
        ...state,
        result: { ok: false, error: "invalid" },
      };
    case "started":
      return { ...state, pending: true, result: null };
    case "finished": {
      if (event.generation !== state.generation) return state;
      const currentDraft = event.draftVersion === state.draftVersion;
      const receipt = event.result.ok ? event.result.submission : undefined;
      return {
        ...state,
        raw: !currentDraft
          ? state.raw
          : event.result.ok
            ? event.draftOnSuccess
            : event.draftOnFailure,
        pending: false,
        result: receipt && !currentDraft ? null : event.result,
        tracked: receipt ? { receipt, viewing: currentDraft } : state.tracked,
      };
    }
  }
}

/** Document-lived draft and immediate submission, shared by paste, import and scan. */
export function createPairingSubmission() {
  let state = initialState;
  let snapshot: PairingSubmissionSnapshot = {
    raw: state.raw,
    pending: state.pending,
    result: state.result,
    tracked: state.tracked,
  };
  const listeners = new Set<() => void>();
  const dispatch = (event: PairingSubmissionEvent) => {
    const next = reducePairingSubmission(state, event);
    if (next === state) return;
    state = next;
    snapshot = {
      raw: state.raw,
      pending: state.pending,
      result: state.result,
      tracked: state.tracked,
    };
    listeners.forEach((listener) => listener());
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    discard() {
      dispatch({ type: "discard" });
    },
    retire() {
      dispatch({ type: "retire" });
    },
    showReceipt() {
      dispatch({ type: "show-receipt" });
    },
    hideReceipt() {
      dispatch({ type: "hide-receipt" });
    },
    clearReceipt() {
      dispatch({ type: "clear-receipt" });
    },
    change(raw: string) {
      dispatch({ type: "change", raw });
    },
    async submit(
      action: (text: string) => Promise<PairingSubmissionResult>,
      suppliedText?: string
    ) {
      if (state.pending) return;
      const draft = state.raw;
      const text = (suppliedText ?? draft).trim();
      const draftOnSuccess = suppliedText === undefined ? "" : draft;
      const draftOnFailure =
        suppliedText !== undefined && !draft.trim() ? text : draft;
      const submittedVersion = state.draftVersion;
      const submittedGeneration = state.generation;
      if (!text) {
        dispatch({ type: "empty" });
        return;
      }
      dispatch({ type: "started" });
      let result: PairingSubmissionResult;
      try {
        result = await action(text);
      } catch {
        result = { ok: false, error: "outcome_unconfirmed" };
      }
      if (!result || typeof result.ok !== "boolean")
        result = { ok: false, error: "outcome_unconfirmed" };
      dispatch({
        type: "finished",
        generation: submittedGeneration,
        draftVersion: submittedVersion,
        draftOnSuccess,
        draftOnFailure,
        result,
      });
    },
  };
}
