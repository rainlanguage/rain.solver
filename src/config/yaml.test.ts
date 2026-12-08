import {
    AppOptions,
    CallBlockTag,
    RoundTrigger,
    RoundTriggerMode,
    RpcSelectionMode,
    TxType,
} from "./yaml";
import { describe, it, assert, expect } from "vitest";
import { writeFileSync, unlinkSync } from "fs";

describe("Test yaml AppOptions", async function () {
    it("test AppOptions fromYaml", async function () {
        // Set up environment variables for fields that should come from env
        process.env.MY_MNEMONIC = "test mnemonic key";
        process.env.MY_RPC = "url=http://rpc1.example.com,url=http://rpc2.example.com";
        process.env.OWNER_PROFILE =
            "0x4444444444444444444444444444444444444444=100,0x5555555555555555555555555555555555555555=max";

        const yaml = `
mnemonic: "$MY_MNEMONIC"
rpc: "$MY_RPC"
walletCount: 10
topupAmount: 0.5
writeRpc:
    - url: http://write-rpc.example.com
rpcSelection: Throttled
wsRpc:
  - url: wss://ws-rpc.example.com
  - url: wss://ws-backup.example.com
    fallback: true
subgraph: ["http://subgraph.example.com"]
contracts:
  v4:
    sushiArbAddress: "0x1111111111111111111111111111111111111111"
    balancerArbAddress: "0x3333333333333333333333333333333333333333"
    dispair: "0x2222222222222222222222222222222222222222"
    stabullArbAddress: "0x4444444444444444444444444444444444444444"
liquidityProviders: 
 - lp1
 - lp2
route: multi
roundTrigger:
  mode: block
  interval: 10
poolUpdateInterval: 30
gasCoveragePercentage: 110
headroom: 2.5
txGas: 15000
quoteGas: 2000000
botMinBalance: 50.5
txType: legacy
gasFeeBlockInterval: 5
priorityFeePercentiles: [50, 90]
maxFeeBaseFeeMultiplier: 1.5
priorityFeeMultiplier: 1.07
blockTime: 3000
txTimeout: 12000
flashblocks: true
multiBroadcast: true
callBlockTag: pending
routerPartialFallback: false
routerPartialFallbackSteps: 6
routerSecondaryRouteTry: all
dryrunGasCache: true
dryrunGasCacheResetTime: 30
dustGasCostMultiplier: 1.5
dustUsdThreshold: 0.25
snapTx: true
snapTxThresholdUsd: 1.5
dustOrderCheck: false
strictMaxOwnerProfileCheck: true
strictMaxOwnerProfilePartialTradeSizeCheck: true
checkWalletBalanceTime: 30
oracleMarketHours: 08:30-23:59
gasLimitMultiplier: 90
timeout: 20000
maxRatio: true
maxConcurrency: 15
skipSweep:
    - "0x8888888888888888888888888888888888888888"
    - "0x9999999999999999999999999999999999999999"
ownerProfile: $OWNER_PROFILE
defaultOwnerLimit: 10
selfFundVaults:
  - token: "0x6666666666666666666666666666666666666666"
    vaultId: "1"
    threshold: "0.5"
    topupAmount: "2.5"
    orderbook: "0x1234567890123456789012345678901234567890"
  - token: "0x7777777777777777777777777777777777777777"
    vaultId: "2"
    threshold: "1.0"
    topupAmount: "3.5"
    orderbook: "0x1234567890123456789012345678901234567890"
sgFilter:
  includeOrders:
    - "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    - "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  includeOwners:
    - "0x9999999999999999999999999999999999999999"
orderbookTradeTypes:
  router:
    - "0x1111111111111111111111111111111111111111"
    - "0x2222222222222222222222222222222222222222"
    - "0x1111111111111111111111111111111111111111"
  interOrderbook:
    - "0x3333333333333333333333333333333333333333"
    - "0x4444444444444444444444444444444444444444"
    - "0x3333333333333333333333333333333333333333"
  intraOrderbook:
    - "0x5555555555555555555555555555555555555555"
    - "0x6666666666666666666666666666666666666666"
    - "0x6666666666666666666666666666666666666666"
  raindexRouter:
    - "0x9999999999999999999999999999999999999999"
  `;

        const path = "./first.test.yaml";
        writeFileSync(path, yaml, "utf8");

        const res = AppOptions.tryFromYamlPath(path);
        assert(res.isOk());
        const result = res.value;
        const expected: AppOptions = {
            key: undefined,
            rpc: [{ url: "http://rpc1.example.com" }, { url: "http://rpc2.example.com" }],
            mnemonic: process.env.MY_MNEMONIC,
            walletCount: 10,
            topupAmount: "0.5",
            writeRpc: [{ url: "http://write-rpc.example.com" }],
            rpcSelection: RpcSelectionMode.Throttled,
            wsRpc: "wss://ws-rpc.example.com",
            wsRpcFallback: "wss://ws-backup.example.com",
            subgraph: ["http://subgraph.example.com"],
            contracts: {
                v4: {
                    sushiArb: "0x1111111111111111111111111111111111111111",
                    balancerArb: "0x3333333333333333333333333333333333333333",
                    dispair: "0x2222222222222222222222222222222222222222",
                    genericArb: undefined,
                    stabullArb: "0x4444444444444444444444444444444444444444",
                },
            },
            liquidityProviders: ["lp1", "lp2"],
            route: "multi",
            roundTrigger: { mode: RoundTriggerMode.Block, interval: 10 },
            poolUpdateInterval: 30,
            gasCoveragePercentage: "110",
            txGas: "15000",
            quoteGas: BigInt(2000000),
            botMinBalance: "50.5",
            txType: TxType.Legacy,
            gasFeeBlockInterval: 5,
            priorityFeePercentiles: [50, 90],
            maxFeeBaseFeeMultiplier: 1.5,
            priorityFeeMultiplier: 1.07,
            blockTime: 3000,
            txTimeout: 12000,
            flashblocks: true,
            multiBroadcast: true,
            callBlockTag: CallBlockTag.Pending,
            gasLimitMultiplier: 90,
            timeout: 20000,
            maxRatio: true,
            ownerProfile: {
                "0x4444444444444444444444444444444444444444": 100,
                "0x5555555555555555555555555555555555555555": Number.MAX_SAFE_INTEGER,
            },
            defaultOwnerLimit: 10,
            selfFundVaults: [
                {
                    token: "0x6666666666666666666666666666666666666666",
                    vaultId: "1",
                    threshold: "0.5",
                    topupAmount: "2.5",
                    orderbook: "0x1234567890123456789012345678901234567890",
                },
                {
                    token: "0x7777777777777777777777777777777777777777",
                    vaultId: "2",
                    threshold: "1.0",
                    topupAmount: "3.5",
                    orderbook: "0x1234567890123456789012345678901234567890",
                },
            ],
            sgFilter: {
                includeOrders: new Set([
                    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                ]),
                excludeOrders: undefined,
                includeOwners: new Set(["0x9999999999999999999999999999999999999999"]),
                excludeOwners: undefined,
                includeOrderbooks: undefined,
                excludeOrderbooks: undefined,
            },
            orderbookTradeTypes: {
                router: new Set([`0x${"1".repeat(40)}`, `0x${"2".repeat(40)}`]),
                interOrderbook: new Set([`0x${"3".repeat(40)}`, `0x${"4".repeat(40)}`]),
                intraOrderbook: new Set([`0x${"5".repeat(40)}`, `0x${"6".repeat(40)}`]),
                raindexRouter: new Set([`0x${"9".repeat(40)}`]),
            },
            maxConcurrency: 15,
            skipSweep: new Set([`0x${"8".repeat(40)}`, `0x${"9".repeat(40)}`]),
            headroom: 102.5,
            sweepWalletTime: 0,
            convertToGasTime: 0,
            rotateMultiWallet: false,
            routerPartialFallback: false,
            routerPartialFallbackSteps: 6,
            routerSecondaryRouteTry: "all",
            dryrunGasCache: true,
            dryrunGasCacheResetTime: 30,
            dustGasCostMultiplier: 1.5,
            dustUsdThreshold: 0.25,
            snapTx: true,
            snapTxThresholdUsd: 1_500000000000000000n,
            dustOrderCheck: false,
            strictMaxOwnerProfileCheck: true,
            strictMaxOwnerProfilePartialTradeSizeCheck: true,
            checkWalletBalanceTime: 30,
            oracleMarketHours: { open: 510, close: 1439 },
        };

        // AppOptions returned from fromYaml() should match expected
        assert.deepEqual(result, expected);

        // cleanup the temporary file
        unlinkSync(path);
    });

    it("test AppOptions tryFrom", async function () {
        // Set up environment variables for fields that should come from env
        process.env.MY_KEY = "0x" + "a".repeat(64);
        process.env.MY_RPC = "url=http://rpc1.example.com,url=http://rpc2.example.com";

        const input = {
            key: "$MY_KEY",
            rpc: "$MY_RPC",
            writeRpc: [{ url: "http://write-rpc.example.com" }],
            subgraph: ["http://subgraph.example.com"],
            contracts: {
                v5: {
                    sushiArbAddress: "0x1111111111111111111111111111111111111111",
                    dispair: "0x2222222222222222222222222222222222222222",
                    genericArbAddress: "0x3333333333333333333333333333333333333333",
                },
            },
            liquidityProviders: ["lp1", "lp2"],
            route: "multi",
            roundTrigger: { mode: "time", interval: "20000" },
            poolUpdateInterval: "30",
            gasCoveragePercentage: "110",
            txGas: "15000",
            quoteGas: "2000000",
            botMinBalance: "50.5",
            blockTime: "2000",
            gasLimitMultiplier: "90",
            timeout: "20000",
            maxRatio: true,
            maxConcurrency: undefined,
            skipSweep: undefined,
            sweepWalletTime: "10",
            convertToGasTime: "2",
            rotateMultiWallet: true,
            ownerProfile: [
                { "0x4444444444444444444444444444444444444444": "100" },
                { "0x5555555555555555555555555555555555555555": "max" },
            ],
            selfFundVaults: [
                {
                    token: "0x6666666666666666666666666666666666666666",
                    vaultId: "1",
                    threshold: "0.5",
                    topupAmount: "2.5",
                    orderbook: "0x1234567890123456789012345678901234567890",
                },
                {
                    token: "0x7777777777777777777777777777777777777777",
                    vaultId: "2",
                    threshold: "1.0",
                    topupAmount: "3.5",
                    orderbook: "0x1234567890123456789012345678901234567890",
                },
            ],
            sgFilter: {
                includeOrders: [
                    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                ],
                includeOwners: ["0x9999999999999999999999999999999999999999"],
            },
            orderbookTradeTypes: {
                router: [`0x${"1".repeat(40)}`, `0x${"2".repeat(40)}`, `0x${"1".repeat(40)}`], // duplicate to test set
                interOrderbook: [
                    `0x${"3".repeat(40)}`,
                    `0x${"4".repeat(40)}`,
                    `0x${"3".repeat(40)}`, // duplicate to test set
                ],
                intraOrderbook: [
                    `0x${"5".repeat(40)}`,
                    `0x${"6".repeat(40)}`,
                    `0x${"6".repeat(40)}`, // duplicate to test set
                ],
                raindexRouter: [`0x${"9".repeat(40)}`],
            },
        };
        // flashblocks needs a ws rpc to subscribe through
        const flashblocksRes = AppOptions.tryFrom({ ...input, flashblocks: true });
        assert(flashblocksRes.isErr());
        assert.ok(
            String(flashblocksRes.error.cause).includes(
                "flashblocks requires a wsRpc to subscribe through",
            ),
        );
        assert(
            AppOptions.tryFrom({
                ...input,
                flashblocks: true,
                wsRpc: "wss://ws-rpc.example.com",
            }).isOk(),
        );
        // blockTime is required, there is no silent default
        const noBlockTimeRes = AppOptions.tryFrom({ ...input, blockTime: undefined });
        assert(noBlockTimeRes.isErr());
        assert.ok(String(noBlockTimeRes.error.cause).includes("blockTime is required"));
        const zeroBlockTimeRes = AppOptions.tryFrom({ ...input, blockTime: "0" });
        assert(zeroBlockTimeRes.isErr());
        assert.ok(String(zeroBlockTimeRes.error.cause).includes("blockTime is required"));
        // txTimeout is optional, but when set it is an integer greater than 0
        for (const txTimeout of ["0", "abc", "1.5"]) {
            const txTimeoutRes = AppOptions.tryFrom({ ...input, txTimeout });
            assert(txTimeoutRes.isErr());
            // a value off the pattern fails with its own message, a 0 fails in the callback
            const { message, cause } = txTimeoutRes.error;
            assert.ok(`${message} ${cause}`.includes("invalid txTimeout value"));
        }
        // the round trigger is required, both of its fields
        const noTriggerRes = AppOptions.tryFrom({ ...input, roundTrigger: undefined });
        assert(noTriggerRes.isErr());
        assert.equal(
            noTriggerRes.error.message,
            "roundTrigger.mode is required, expected either of time, block",
        );
        const noIntervalRes = AppOptions.tryFrom({ ...input, roundTrigger: { mode: "time" } });
        assert(noIntervalRes.isErr());

        const res = AppOptions.tryFrom(input);
        assert(res.isOk());
        const result = res.value;

        // Assertions for the env-provided fields:
        assert.deepEqual(result.key, process.env.MY_KEY);
        assert.deepEqual(result.rpc, [
            { url: "http://rpc1.example.com" },
            { url: "http://rpc2.example.com" },
        ]);

        // Assertions for directly specified fields:
        assert.deepEqual(result.writeRpc, [{ url: "http://write-rpc.example.com" }]);
        assert.deepEqual(result.subgraph, ["http://subgraph.example.com"]);
        assert.deepEqual(
            result.contracts.v5?.sushiArb,
            "0x1111111111111111111111111111111111111111".toLowerCase(),
        );
        assert.deepEqual(
            result.contracts.v5?.dispair,
            "0x2222222222222222222222222222222222222222".toLowerCase(),
        );
        assert.deepEqual(
            result.contracts.v5?.genericArb,
            "0x3333333333333333333333333333333333333333".toLowerCase(),
        );
        assert.deepEqual(result.liquidityProviders, ["lp1", "lp2"]);
        assert.deepEqual(result.route, "multi");

        // the round trigger as given, it has no default
        assert.deepEqual(result.roundTrigger, { mode: RoundTriggerMode.Time, interval: 20000 });
        assert.deepEqual(result.poolUpdateInterval, 30);
        // gasCoveragePercentage was resolved with returnAsString
        assert.deepEqual(result.gasCoveragePercentage, "110");
        // txGas is returned as a string ("15000")
        assert.deepEqual(result.txGas, "15000");
        // quoteGas is converted to bigint
        assert.deepEqual(result.quoteGas, BigInt(2000000));
        // botMinBalance is resolved as string ("50.5")
        assert.deepEqual(result.botMinBalance, "50.5");
        // the gas fee options take their defaults
        assert.deepEqual(result.txType, TxType.Eip1559);
        assert.deepEqual(result.gasFeeBlockInterval, 10);
        assert.deepEqual(result.priorityFeePercentiles, [75]);
        assert.deepEqual(result.maxFeeBaseFeeMultiplier, 2);
        assert.deepEqual(result.priorityFeeMultiplier, 1);
        assert.deepEqual(result.blockTime, 2000);
        assert.equal(result.txTimeout, undefined); // unset, the receipt wait uses its own default
        assert.deepEqual(result.gasLimitMultiplier, 90);
        assert.deepEqual(result.timeout, 20000);
        assert.equal(result.maxRatio, true);
        assert.equal(result.maxConcurrency, 1);
        assert.equal(result.headroom, 102.5);

        // ownerProfile
        const expectedOwnerProfile = {
            "0x4444444444444444444444444444444444444444": 100,
            "0x5555555555555555555555555555555555555555": Number.MAX_SAFE_INTEGER,
        };
        assert.deepEqual(result.ownerProfile, expectedOwnerProfile);

        // selfFundVaults
        const expectedselfFundVaults = [
            {
                token: "0x6666666666666666666666666666666666666666".toLowerCase(),
                vaultId: "1",
                threshold: "0.5",
                topupAmount: "2.5",
                orderbook: "0x1234567890123456789012345678901234567890",
            },
            {
                token: "0x7777777777777777777777777777777777777777".toLowerCase(),
                vaultId: "2",
                threshold: "1.0",
                topupAmount: "3.5",
                orderbook: "0x1234567890123456789012345678901234567890",
            },
        ];
        assert.deepEqual(result.selfFundVaults, expectedselfFundVaults);

        // sgFilter
        const expectedSgFilter = {
            includeOrders: new Set([
                "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            ]),
            excludeOrders: undefined,
            includeOwners: new Set(["0x9999999999999999999999999999999999999999"]),
            excludeOwners: undefined,
            includeOrderbooks: undefined,
            excludeOrderbooks: undefined,
        };
        assert.deepEqual(result.sgFilter!.includeOrders, expectedSgFilter.includeOrders);
        assert.deepEqual(result.sgFilter!.includeOwners, expectedSgFilter.includeOwners);

        // orderbookTradeTypes
        assert.deepEqual(result.orderbookTradeTypes, {
            router: new Set<string>([`0x${"1".repeat(40)}`, `0x${"2".repeat(40)}`]),
            interOrderbook: new Set<string>([`0x${"3".repeat(40)}`, `0x${"4".repeat(40)}`]),
            intraOrderbook: new Set<string>([`0x${"5".repeat(40)}`, `0x${"6".repeat(40)}`]),
            raindexRouter: new Set<string>([`0x${"9".repeat(40)}`]),
        });

        assert.deepEqual(result.skipSweep, new Set());
        assert.equal(result.sweepWalletTime, 10);
        assert.equal(result.convertToGasTime, 2);
        assert.equal(result.rotateMultiWallet, true);
        assert.equal(result.routerPartialFallback, true); // should be default true
        assert.equal(result.routerPartialFallbackSteps, 4); // should be default 4
        assert.equal(result.routerSecondaryRouteTry, "max"); // should be default max
        assert.equal(result.dryrunGasCache, false); // should be default false
        assert.equal(result.dryrunGasCacheResetTime, 60); // should be default 60
        assert.equal(result.dustGasCostMultiplier, 1); // should be default 1
        assert.equal(result.dustUsdThreshold, 0); // should be default 0
        assert.equal(result.snapTx, false); // should be default false
        assert.equal(result.snapTxThresholdUsd, 0n); // should be default 0
        assert.equal(result.dustOrderCheck, true); // should be default true
        assert.equal(result.strictMaxOwnerProfileCheck, false); // should be default false
        assert.equal(result.strictMaxOwnerProfilePartialTradeSizeCheck, false); // should be default false
        assert.equal(result.checkWalletBalanceTime, 15); // should be default 15
        assert.equal(result.defaultOwnerLimit, 5); // should be default 5
        assert.equal(result.rpcSelection, RpcSelectionMode.Immediate); // should be default immediate
        assert.equal(result.wsRpc, undefined); // no ws rpc when unset
        assert.equal(result.wsRpcFallback, undefined); // no ws fallback when unset
        assert.equal(result.flashblocks, false); // should be default false
        assert.equal(result.multiBroadcast, false); // should be default false
        assert.equal(result.callBlockTag, undefined); // no block tag when unset
        assert.deepEqual(result.oracleMarketHours, { open: 0, close: 1439 }); // should be default 00:00-23:59
    });

    it("test AppOptions rpcSelection", async function () {
        const yaml = (rpcSelection: string) => `
rpc:
  - url: http://rpc.example.com
subgraph: ["http://subgraph.example.com"]
key: "0x${"1".repeat(64)}"
botMinBalance: 1
blockTime: 1000
roundTrigger:
  mode: time
  interval: 0
contracts:
  v4:
    dispair: "0x2222222222222222222222222222222222222222"
${rpcSelection}
`;
        const resolve = (rpcSelection: string) => {
            const res = AppOptions.tryFromYamlString(yaml(rpcSelection));
            assert(res.isOk());
            return res.value.rpcSelection;
        };

        // default
        assert.equal(resolve(""), RpcSelectionMode.Immediate);
        assert.equal(resolve("rpcSelection:"), RpcSelectionMode.Immediate);

        // happy, case insensitive
        assert.equal(resolve("rpcSelection: immediate"), RpcSelectionMode.Immediate);
        assert.equal(resolve("rpcSelection: THROTTLED"), RpcSelectionMode.Throttled);

        // happy from env, default for unset env
        process.env.RPC_SELECTION_YAML_TEST = "throttled";
        assert.equal(
            resolve('rpcSelection: "$RPC_SELECTION_YAML_TEST"'),
            RpcSelectionMode.Throttled,
        );
        delete process.env.RPC_SELECTION_YAML_TEST;
        assert.equal(
            resolve('rpcSelection: "$RPC_SELECTION_YAML_TEST"'),
            RpcSelectionMode.Immediate,
        );

        // unhappy
        for (const bad of ["rpcSelection: fast", "rpcSelection: true", "rpcSelection: 1"]) {
            const res = AppOptions.tryFromYamlString(yaml(bad));
            assert(res.isErr());
            assert.include(
                String((res.error as any).cause?.message ?? res.error.message),
                "expected either of immediate, throttled for rpcSelection",
            );
        }
    });
});

describe("Test CallBlockTag", () => {
    it("should list all possible tags", () => {
        expect(CallBlockTag.all).toEqual(["latest", "earliest", "pending", "safe", "finalized"]);
    });

    it("resolve should accept each possible tag, case insensitive", () => {
        for (const tag of CallBlockTag.all) {
            assert.equal(CallBlockTag.resolve(tag), tag);
            assert.equal(CallBlockTag.resolve(tag.toUpperCase()), tag);
        }
    });

    it("resolve should return undefined when unset", () => {
        assert.equal(CallBlockTag.resolve(undefined), undefined);
        assert.equal(CallBlockTag.resolve(null), undefined);
        assert.equal(CallBlockTag.resolve(""), undefined);
    });

    it("resolve should read the tag from a set env and return undefined for an unset env", () => {
        process.env.CALL_BLOCK_TAG_TEST = "pending";
        assert.equal(CallBlockTag.resolve("$CALL_BLOCK_TAG_TEST"), "pending");

        delete process.env.CALL_BLOCK_TAG_TEST;
        assert.equal(CallBlockTag.resolve("$CALL_BLOCK_TAG_TEST"), undefined);
    });

    it("resolve should throw for an unknown tag", () => {
        for (const input of ["some", "latestt", 12, true, {}]) {
            assert.throws(
                () => CallBlockTag.resolve(input),
                /expected either of latest, earliest, pending, safe, finalized for callBlockTag/,
            );
        }
    });

    it("fromYaml should reject an unknown callBlockTag", () => {
        const res = AppOptions.tryFromYamlString(`
rpc:
  - url: http://rpc.example.com
subgraph: ["http://subgraph.example.com"]
key: "0x${"1".repeat(64)}"
botMinBalance: 1
blockTime: 1000
roundTrigger:
  mode: time
  interval: 0
contracts:
  v4:
    dispair: "0x2222222222222222222222222222222222222222"
callBlockTag: soon
`);
        assert(res.isErr());
        assert.include(
            String((res.error as any).cause?.message ?? res.error.message),
            "for callBlockTag",
        );
    });

    it("getCallBlockTag should return empty params when no tag is configured", () => {
        expect(CallBlockTag.getCallBlockTag(undefined)).toEqual({});
        expect(CallBlockTag.getCallBlockTag({} as any)).toEqual({});
        expect(CallBlockTag.getCallBlockTag({ callBlockTag: undefined } as any)).toEqual({});
    });

    it("getCallBlockTag should return the configured tag as the blockTag param", () => {
        for (const tag of CallBlockTag.all) {
            expect(CallBlockTag.getCallBlockTag({ callBlockTag: tag } as any)).toEqual({
                blockTag: tag,
            });
        }
    });
});

describe("Test TxType", () => {
    it("should list all tx types", () => {
        expect(TxType.all).toEqual(["eip1559", "legacy"]);
    });

    it("resolve should accept each type, case insensitive, eip1559 when unset", () => {
        for (const type of TxType.all) {
            assert.equal(TxType.resolve(type), type);
            assert.equal(TxType.resolve(type.toUpperCase()), type);
        }
        assert.equal(TxType.resolve(undefined), TxType.Eip1559);
        assert.equal(TxType.resolve(null), TxType.Eip1559);
        assert.equal(TxType.resolve(""), TxType.Eip1559);
    });

    it("resolve should throw for an unknown type", () => {
        for (const bad of ["eip2930", "fast", 1, true]) {
            assert.throws(
                () => TxType.resolve(bad),
                "expected either of eip1559, legacy for txType",
            );
        }
    });

    it("resolve should read an env value", () => {
        process.env.TEST_TX_TYPE = "Legacy";
        assert.equal(TxType.resolve("$TEST_TX_TYPE"), TxType.Legacy);
        delete process.env.TEST_TX_TYPE;
        assert.equal(TxType.resolve("$TEST_TX_TYPE"), TxType.Eip1559);
    });
});

describe("Test RoundTrigger", () => {
    it("should list all round trigger modes", () => {
        expect(RoundTriggerMode.all).toEqual(["time", "block"]);
    });

    it("resolve should throw when the mode is not set, it has no default", () => {
        // a plain string is not the map, so it has no mode either
        for (const input of [undefined, null, {}, { mode: "" }, { interval: "10" }, "block"]) {
            assert.throws(
                () => RoundTrigger.resolve(input),
                "roundTrigger.mode is required, expected either of time, block",
            );
        }
    });

    it("resolve should throw when the interval is not set, it has no default", () => {
        for (const mode of ["time", "block"]) {
            for (const interval of [undefined, null, ""]) {
                assert.throws(
                    () => RoundTrigger.resolve({ mode, interval }),
                    "roundTrigger.interval is required, the ms after the round in the time mode or the sealed blocks in the block mode",
                );
            }
        }
    });

    it("resolve should accept each mode, case insensitive, with its interval", () => {
        assert.deepEqual(RoundTrigger.resolve({ mode: "BLOCK", interval: "1" }), {
            mode: RoundTriggerMode.Block,
            interval: 1,
        });
        assert.deepEqual(RoundTrigger.resolve({ mode: "Block", interval: "10" }), {
            mode: RoundTriggerMode.Block,
            interval: 10,
        });
        assert.deepEqual(RoundTrigger.resolve({ mode: "time", interval: "2500" }), {
            mode: RoundTriggerMode.Time,
            interval: 2500,
        });
        // no wait at all between the rounds in the time mode
        assert.deepEqual(RoundTrigger.resolve({ mode: "time", interval: "0" }), {
            mode: RoundTriggerMode.Time,
            interval: 0,
        });
    });

    it("resolve should read the mode and the interval from env", () => {
        process.env.TEST_ROUND_TRIGGER_MODE = "block";
        process.env.TEST_ROUND_TRIGGER_INTERVAL = "5";
        const input = {
            mode: "$TEST_ROUND_TRIGGER_MODE",
            interval: "$TEST_ROUND_TRIGGER_INTERVAL",
        };
        assert.deepEqual(RoundTrigger.resolve(input), {
            mode: RoundTriggerMode.Block,
            interval: 5,
        });
        // an unset env is a field not set
        delete process.env.TEST_ROUND_TRIGGER_INTERVAL;
        assert.throws(
            () => RoundTrigger.resolve(input),
            "roundTrigger.interval is required, the ms after the round in the time mode or the sealed blocks in the block mode",
        );
        delete process.env.TEST_ROUND_TRIGGER_MODE;
        assert.throws(
            () => RoundTrigger.resolve(input),
            "roundTrigger.mode is required, expected either of time, block",
        );
    });

    it("resolve should throw for an unknown mode", () => {
        for (const bad of ["interval", "fast", true, 1]) {
            assert.throws(
                () => RoundTrigger.resolve({ mode: bad }),
                "expected either of time, block for roundTrigger.mode",
            );
        }
    });

    it("resolve should throw for an interval that is not an integer in the mode's range", () => {
        for (const bad of ["-1", "1.5", "abc"]) {
            assert.throws(
                () => RoundTrigger.resolve({ mode: "time", interval: bad }),
                "invalid roundTrigger.interval value, must be an integer greater than equal to 0 in the time mode",
            );
        }
        for (const bad of ["0", "-1", "1.5", "abc"]) {
            assert.throws(
                () => RoundTrigger.resolve({ mode: "block", interval: bad }),
                "invalid roundTrigger.interval value, must be an integer greater than 0 in the block mode",
            );
        }
    });
});
