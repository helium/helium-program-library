import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";
import { expect } from "chai";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import {
  lastClaimedEpoch,
  newKey,
  registrarEpoch,
  setUpDelegation,
  stubChain,
  testProvider,
} from "./helpers/chainFixture";

// What the stubbed React data hooks return for the hook under test.
let hookState: {
  provider?: ReturnType<typeof testProvider>;
  delegatedPositions?: any[];
  delegationClaimBots?: any[];
};

// Loads `target` fresh, with the modules in `stubs` (absolute path to exports)
// replaced, then puts the module cache back.
const loadWithStubs = (target: string, stubs: Record<string, unknown>) => {
  const paths = [target, ...Object.keys(stubs)];
  const saved = new Map(paths.map((path) => [path, require.cache[path]]));
  delete require.cache[target];
  for (const [path, exports] of Object.entries(stubs)) {
    require.cache[path] = {
      id: path,
      filename: path,
      loaded: true,
      exports,
    } as NodeModule;
  }
  try {
    return require(target);
  } finally {
    for (const [path, mod] of saved) {
      if (mod) require.cache[path] = mod;
      else delete require.cache[path];
    }
  }
};

const dataHookStubs = () => ({
  [require.resolve("@helium/automation-hooks")]: {
    ...require("@helium/automation-hooks"),
    useDelegationClaimBots: () => ({
      accounts: hookState.delegationClaimBots,
    }),
    useDelegationClaimBot: () => ({ info: undefined }),
    useTaskQueue: () => ({ info: undefined }),
  },
  // The hpl-crons and tuktuk IDLs are not on the stub chain.
  [require.resolve("@helium/hpl-crons-sdk")]: {
    ...require("@helium/hpl-crons-sdk"),
    init: async () => ({}),
  },
  [require.resolve("@helium/tuktuk-sdk")]: {
    ...require("@helium/tuktuk-sdk"),
    init: async () => ({}),
  },
  [require.resolve("../src/contexts/heliumVsrContext")]: {
    useHeliumVsrState: () => ({
      provider: hookState.provider,
      unixNow: 1,
      refetch: () => {},
    }),
  },
  [require.resolve("../src/hooks/useDelegatedPositions")]: {
    useDelegatedPositions: () => ({ accounts: hookState.delegatedPositions }),
  },
  [require.resolve("../src/hooks/usePositionFees")]: {
    PREPAID_TX_FEES: 0.01,
    usePositionsFees: () => ({ loading: false }),
  },
  [require.resolve("../src/hooks/useProxyConfig")]: {
    useProxyConfig: () => ({ info: { seasons: [] } }),
  },
  [require.resolve("../src/hooks/useRegistrar")]: {
    useRegistrar: () => ({ info: undefined }),
  },
});

// Runs the hook in one server render and returns what it returned.
const renderHook = <T>(hook: () => T): T => {
  let result: T | undefined;
  const Probe = () => {
    result = hook();
    return null;
  };
  renderToString(createElement(Probe));
  return result!;
};

const rejection = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (e: any) {
    return e.message as string;
  }
  return undefined;
};

const unissuedMessage = (epoch: number) =>
  `Rewards for epoch ${epoch} have not been issued yet, so the delegation cannot change or close yet.`;

// Expires at the start of epoch lastClaimedEpoch + 3, before the registrar
// clock's epoch, so close_delegation_v0 requires epochs up to
// epoch(expiration - 1) = lastClaimedEpoch + 2.
const expiredTs = (lastClaimedEpoch + 3) * EPOCH_LENGTH;
const closeBoundEpoch = lastClaimedEpoch + 2;

describe("delegation hooks", () => {
  let restoreChain: () => void;
  beforeEach(() => {
    restoreChain = stubChain();
    hookState = { provider: testProvider() };
  });
  afterEach(() => {
    restoreChain();
  });

  const delegateHook = (
    delegatedPosition: ReturnType<typeof setUpDelegation>["delegatedPosition"]
  ) => {
    hookState.delegatedPositions = [
      { publicKey: newKey(), info: delegatedPosition },
    ];
    hookState.delegationClaimBots = [{ publicKey: newKey(), info: undefined }];
    const { useDelegatePosition } = loadWithStubs(
      require.resolve("../src/hooks/useDelegatePosition"),
      dataHookStubs()
    );
    return useDelegatePosition;
  };

  it("refuses a change while an epoch the change requires is unissued", async () => {
    const unissuedEpoch = lastClaimedEpoch + 2;
    const { position, delegatedPosition } = setUpDelegation({
      unissuedEpoch,
      expirationTs: (registrarEpoch + 100) * EPOCH_LENGTH,
    });
    const useDelegatePosition = delegateHook(delegatedPosition);
    const { delegatePosition } = renderHook(() =>
      useDelegatePosition({
        position,
        subDao: { pubkey: newKey() } as any,
      })
    );

    const message = await rejection(() =>
      delegatePosition({ onInstructions: async () => {} })
    );

    expect(message).to.equal(unissuedMessage(unissuedEpoch));
  });

  it("refuses to close an expired delegation while the last epoch close requires is unissued", async () => {
    const { position, delegatedPosition } = setUpDelegation({
      unissuedEpoch: closeBoundEpoch,
      expirationTs: expiredTs,
    });
    const useDelegatePosition = delegateHook(delegatedPosition);
    const { delegatePosition } = renderHook(() =>
      useDelegatePosition({
        position,
        subDao: { pubkey: newKey() } as any,
      })
    );

    const message = await rejection(() =>
      delegatePosition({ onInstructions: async () => {} })
    );

    expect(message).to.equal(unissuedMessage(closeBoundEpoch));
  });

  it("refuses to undelegate while the last epoch close requires is unissued", async () => {
    const { position } = setUpDelegation({
      unissuedEpoch: closeBoundEpoch,
      expirationTs: expiredTs,
    });
    const { useUndelegatePosition } = loadWithStubs(
      require.resolve("../src/hooks/useUndelegatePosition"),
      dataHookStubs()
    );
    const { undelegatePosition } = renderHook(() =>
      useUndelegatePosition({ position })
    );

    const message = await rejection(() =>
      undelegatePosition({ onInstructions: async () => {} })
    );

    expect(message).to.equal(unissuedMessage(closeBoundEpoch));
  });
});
