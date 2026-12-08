import assert from "assert";
import { parse } from "yaml";
import { readFileSync } from "fs";
import { RpcConfig, RpcSelectionMode } from "../rpc";
import { parseUnits } from "viem";
import { Result } from "../common";
import { SgFilter } from "../subgraph/filter";
import { OracleMarketHours } from "../oracle/types";
import { AppOptionsError, AppOptionsErrorType } from "./error";
import { FLOAT_PATTERN, INT_PATTERN, Validator, readValue } from "./validators";

export { RpcSelectionMode };

/** Represents a type for self-funding vaults from config */
export type SelfFundVault = {
    token: string;
    vaultId: string;
    orderbook: string;
    threshold: string;
    topupAmount: string;
};

/**
 * Specifies the enabled trade types for each orderbook address.
 * If an orderbook address is not present in any of the sets, it
 * means that all trade types are enabled for that orderbook.
 */
export type OrderbookTradeTypes = {
    router: Set<string>;
    interOrderbook: Set<string>;
    intraOrderbook: Set<string>;
    raindexRouter: Set<string>;
};

/** Represents a type for app options contracts addresses */
export type AppOptionsContracts = {
    v4?: {
        sushiArb?: `0x${string}`;
        dispair?: `0x${string}`;
        genericArb?: `0x${string}`;
        balancerArb?: `0x${string}`;
        stabullArb?: `0x${string}`;
    };
    v5?: {
        sushiArb?: `0x${string}`;
        dispair?: `0x${string}`;
        genericArb?: `0x${string}`;
        balancerArb?: `0x${string}`;
        stabullArb?: `0x${string}`;
    };
    v6?: {
        sushiArb?: `0x${string}`;
        dispair?: `0x${string}`;
        genericArb?: `0x${string}`;
        balancerArb?: `0x${string}`;
        stabullArb?: `0x${string}`;
        raindexArb?: `0x${string}`;
    };
};

/** Rain Solver app yaml configurations */
export type AppOptions = {
    /** Private key of the bot's wallet, only one of this or mnemonic must be set */
    key?: string;
    /** Mnemonic phrase, only one of this or key must be set */
    mnemonic?: string;
    /** Number of excess wallets for submitting txs, required only when mnemonic option is used */
    walletCount?: number;
    /** Topup amount for excess accounts, required only when mnemonic option is used */
    topupAmount?: string;
    /** List of rpc config, a fallback rpc gets no first tries while a main rpc is healthy, it gets the retry of a failed request when no other main rpc is healthy, with multiBroadcast on every transaction goes to every rpc of the pool, the fallback ones included, and the socket of a fallback ws rpc stays open once it is first used, see RpcConfig.fallback */
    rpc: RpcConfig[];
    /** List of write rpc configs used explicitly for write transactions, a fallback one works as in rpc */
    writeRpc?: RpcConfig[];
    /** How the rpc of a request is picked among the rpc list, see RpcSelectionMode: immediate, a draw over the rpcs' recent success rates that always lands, so a request never waits for a pick, or throttled, a draw that can land on nothing while the rpcs fail, which holds the request back and draws again, default is immediate */
    rpcSelection: RpcSelectionMode;
    /**
     * Optional websocket rpc url. The block number watcher subscribes to new
     * heads over it. The log sync subscribes to the logs of all orderbooks over
     * it, with one subscription. While that logs subscription is down, the log
     * sync reads the logs over http with one query on each new block. Without
     * this url, the log sync always reads the logs that way. It is the main url
     * of the ws rpc, see wsRpcFallback
     */
    wsRpc?: string;
    /**
     * Optional fallback url of the ws rpc, set by an entry of wsRpc with
     * fallback true. The subscriptions move to it after two new heads
     * subscriptions in a row on the main url failed before a head came, the
     * socket failed to open or dropped, or the subscribe failed or timed out.
     * They move back once a probe of the main url, one a minute, gets a head
     * on a heads subscription that is not behind the bot's block number at
     * the probe start, and at most about 2 s of blocks behind it when it
     * comes. Its socket opens only once it is needed
     */
    wsRpcFallback?: string;
    /** List of subgraph urls */
    subgraph: string[];
    /** Option to maximize maxIORatio, default is true */
    maxRatio: boolean;
    /** list of liquidity providers names, default includes all liquidity providers */
    liquidityProviders?: string[];
    /** What starts the next round, see RoundTrigger: in the time mode the next round starts once interval ms passed after the round; in the block mode the next round starts on the sealed block interval blocks past the one the round ran at, at once when it arrived during the round, so a round slower than the interval runs once more and then waits, never once per missed interval, both fields are required and have no default */
    roundTrigger: RoundTrigger;
    /** Gas coverage percentage for each transaction to be considered profitable to be submitted, default is 100 */
    gasCoveragePercentage: string;
    /** Optional timeout (in ms) of the rpc and subgraph requests, default is 15000 */
    timeout: number;
    /** Option to specify time (in minutes) between pools data resets, default is 0 minutes */
    poolUpdateInterval: number;
    /** Minimum bot's wallet gas token balance required for operating, required */
    botMinBalance: string;
    /** Specifies the routing mode 'multi' or 'single' or 'full', default is 'single' */
    route: "single" | "multi" | undefined;
    /** Option to multiply the gas limit estimation from the rpc as percentage, default is 100, ie no change */
    gasLimitMultiplier: number;
    /** Option to set a gas limit for all submitting txs optionally with appended percentage sign to apply as percentage to original gas */
    txGas?: string;
    /** Option to set a static gas limit for quote read calls, default is 1 million */
    quoteGas: bigint;
    /** Optional list owned vaults to fund when their balance falls below specified threshold */
    selfFundVaults?: SelfFundVault[];
    /** Option that specifies the owner limit in form of key/value */
    ownerProfile?: Record<string, number>;
    /** The default limit for owners that have no configured owner profile, default is 5 */
    defaultOwnerLimit: number;
    /** Optional filters for inc/exc orders, owner and orderbooks */
    sgFilter?: SgFilter;
    /** List of contract addresses required for solving */
    contracts: AppOptionsContracts;
    /** Specifies enabled trade types for each orderbook address */
    orderbookTradeTypes: OrderbookTradeTypes;
    /** The number of orders that will be processed concurrently, default is 1, i.e. no concurrency */
    maxConcurrency: number;
    /** List of tokens to skip when sweeping bounty tokens */
    skipSweep: Set<string>;
    /** Trade simulation profitablity headroom, default: 2.5 */
    headroom: number;
    /** Time (in days) to sweep multi wallet holdings back into main wallet, default is 0 meaning no sweep */
    sweepWalletTime: number;
    /** Time (in days) to convert main wallet holdings into gas token, default is 0 meaning no conversion */
    convertToGasTime: number;
    /** Determines if multi wallets should be rotated at runtime, meaning new ones to replace older ones once they runs out of gas, default is false */
    rotateMultiWallet: boolean;
    /**
     * The type of the arb transactions, "eip1559" sends them with a max fee and a
     * priority fee (tip), "legacy" with a single gas price. A chain without a base
     * fee always gets legacy transactions. Default is "eip1559".
     */
    txType: TxType;
    /**
     * The number of sealed blocks between two fetches of the gas fees, the gas
     * price in legacy mode, the fee history (the tip) in eip1559 mode. The fee
     * history also covers this number of blocks. Default is 10.
     */
    gasFeeBlockInterval: number;
    /**
     * The percentiles of the priority fees (tips) of each block in the fee history,
     * one or more, in ascending order with no value repeated, the rpc can reject
     * other lists, the mean of all these values over all the blocks is the market
     * tip a transaction pays, the zero ones of empty blocks left out, 0 when every
     * block paid none, eip1559 mode only. Default is [75].
     */
    priorityFeePercentiles: number[];
    /**
     * The headroom of the max fee over the base fee of a transaction, max fee = base
     * fee x this + tip. The transaction pays only the base fee at inclusion plus the
     * tip, the headroom lets the base fee rise before inclusion, eip1559 mode only.
     * Default is 2.
     */
    maxFeeBaseFeeMultiplier: number;
    /**
     * The multiplier on the market tip, the fee history's mean times this is the
     * tip a transaction pays, eip1559 mode only, must be greater than 0. Default is 1.
     */
    priorityFeeMultiplier: number;
    /** The average block time (in ms) of the operating chain, used as the polling interval of the block number watcher and the transaction receipt wait, see txTimeout for the timeout of the receipt wait, required */
    blockTime: number;
    /** The time (in ms) the receipt wait of a sent transaction lasts before it times out, default is 3 block times and at least 5000 */
    txTimeout?: number;
    /** Subscribes the block number watcher to flashblocks heads instead of new heads over the ws rpc, only supported on Base chain, requires wsRpc, default is false */
    flashblocks: boolean;
    /** Broadcasts each signed transaction through all the configured write rpcs (or all rpcs when no write rpc is set) at the same time, the fallback ones included, taking the first accepted one, default is false */
    multiBroadcast: boolean;
    /** Specifies the block tag usde on eth_call and eth_estimateGas RPC calls, possible values are 'latest', 'earliest', 'pending', 'safe', 'finalized', not all chains support each tag, default is viem client's default, usually latest */
    callBlockTag?: CallBlockTag;
    /** Adds the backoff sizes of the found trade size, three quarters of it and its halved sizes, to the router mode trade size batch that gets validated against the onchain dryrun concurrently, for every order, default is true */
    routerPartialFallback: boolean;
    /** The number of halved sizes in a router mode trade size batch, the three quarters size comes on top, default is 4 */
    routerPartialFallbackSteps: number;
    /** Sets which orders get a secondary router mode try with the failing route dexes excluded after an onchain rejection, "all" for every order, "max" for orders of max profile owners only, "off" for none, default is "max" */
    routerSecondaryRouteTry: "all" | "max" | "off";
    /** Enables the dryrun gas cache that keeps an average gas limit per order pair for sushi route processor trades and skips the init dryrun once enough samples are in, default is false */
    dryrunGasCache: boolean;
    /** Time (in minutes) between dryrun gas cache resets, default is 60 */
    dryrunGasCacheResetTime: number;
    /** Multiplier of the trade tx gas cost below which a trade size counts as dust and gets skipped, 0 disables the gas cost dust check, default is 1 */
    dustGasCostMultiplier: number;
    /** USD value below which a trade size counts as dust and gets skipped, when both dust checks are set a trade must fail both to count as dust, 0 disables the usd dust check, default is 0 */
    dustUsdThreshold: number;
    /** Submits a router mode trade at the found trade size right away with the cached dryrun gas and no dryrun at all (no backoff sizes either), when the order pair has a dryrun gas cache and the estimated profit covers the min expected bounty and exceeds snapTxThresholdUsd, requires dryrunGasCache, default is false */
    snapTx: boolean;
    /** USD value the estimated profit of a trade must exceed for it to be submitted as a snap tx, kept as 18 point decimals, default is 0 */
    snapTxThresholdUsd: bigint;
    /** Runs the dust check on each order's whole max output before any simulation and skips the dust ones for the round, the router mode partial trade size dust check is not affected, default is true */
    dustOrderCheck: boolean;
    /** When true, zero output balance pairs of max profile owners go to round processing, when false, all zero output balance pairs are skipped, default is false */
    strictMaxOwnerProfileCheck: boolean;
    /** When true, orders of max profile owners get the backoff sizes in their router mode trade size batch even with routerPartialFallback disabled, and a dust found trade size backs off from the full size for them instead of bailing out, default is false */
    strictMaxOwnerProfilePartialTradeSizeCheck: boolean;
    /** Time (in minutes) to to check the operating wallet balances, 0 means dont ever check wallet balance, default is 15 mins */
    checkWalletBalanceTime: number;
    /** Daily market hours (UTC) of the known oracles. Out of these hours, orders with a known oracle skip the oracle fetch. A close before the open is on the next day, e.g. 09:00-00:59. A session belongs to the day it opens on, and no session opens on saturday or sunday. Default is 00:00-23:59, all day on weekdays */
    oracleMarketHours: OracleMarketHours;
};

/** Provides methods to instantiate and validate AppOptions */
export namespace AppOptions {
    /**
     * Instantiates and validates configurations details from the given yaml file path
     * @param path - The path to the yaml config file
     */
    export function tryFromYamlPath(path: string): Result<AppOptions, AppOptionsError> {
        try {
            const content = readFileSync(path, { encoding: "utf8" });
            return AppOptions.tryFromYamlString(content);
        } catch (error) {
            return Result.err(
                new AppOptionsError(
                    "Failed to read the given yaml file",
                    AppOptionsErrorType.ReadFileError,
                    error,
                ),
            );
        }
    }

    /**
     * Instantiates and validates configurations details from the given yaml string
     * @param yaml - The yaml config string
     */
    export function tryFromYamlString(yaml: string): Result<AppOptions, AppOptionsError> {
        try {
            const obj = parse(yaml, {
                // parse any number as string for unified validations
                reviver: (_k, v) =>
                    typeof v === "number" || typeof v === "bigint" ? v.toString() : v,
            });
            return AppOptions.tryFrom(obj);
        } catch (error: any) {
            return Result.err(
                new AppOptionsError(
                    "Failed to parse the given yaml string",
                    AppOptionsErrorType.YamlParseError,
                    error,
                ),
            );
        }
    }

    /**
     * Instantiates and validates configurations details from the given input
     * @param input - The configuration object
     */
    export function tryFrom(input: any): Result<AppOptions, AppOptionsError> {
        try {
            const wsRpc = Validator.resolveWsRpc(input.wsRpc);
            const flashblocks = Validator.resolveBool(
                input.flashblocks,
                "expected a boolean value for flashblocks",
                false,
            );
            assert(!flashblocks || wsRpc.url, "flashblocks requires a wsRpc to subscribe through");
            return Result.ok({
                ...Validator.resolveWalletKey(input),
                contracts: Validator.resolveContracts(input),
                rpc: Validator.resolveRpc(input.rpc),
                writeRpc: Validator.resolveRpc(input.writeRpc, true),
                rpcSelection: Validator.resolveRpcSelection(input.rpcSelection),
                wsRpc: wsRpc.url,
                wsRpcFallback: wsRpc.fallback,
                flashblocks,
                multiBroadcast: Validator.resolveBool(
                    input.multiBroadcast,
                    "expected a boolean value for multiBroadcast",
                    false,
                ),
                subgraph: Validator.resolveUrls(
                    input.subgraph,
                    "expected array of subgraph urls with at least 1 url",
                ),
                liquidityProviders: Validator.resolveLiquidityProviders(input.liquidityProviders),
                route: Validator.resolveRouteType(input.route),
                ownerProfile: Validator.resolveOwnerProfile(input.ownerProfile),
                defaultOwnerLimit: Validator.resolveNumericValue(
                    input.defaultOwnerLimit,
                    INT_PATTERN,
                    "invalid defaultOwnerLimit value, must be an integer greater than 0",
                    "5",
                    undefined,
                    (defaultOwnerLimit) =>
                        assert(
                            defaultOwnerLimit > 0,
                            "invalid defaultOwnerLimit value, must be an integer greater than 0",
                        ),
                ),
                routerPartialFallbackSteps: Validator.resolveNumericValue(
                    input.routerPartialFallbackSteps,
                    INT_PATTERN,
                    "invalid routerPartialFallbackSteps value, must be an integer greater than 0",
                    "4",
                    undefined,
                    (routerPartialFallbackSteps) =>
                        assert(
                            routerPartialFallbackSteps > 0,
                            "invalid routerPartialFallbackSteps value, must be an integer greater than 0",
                        ),
                ),
                selfFundVaults: Validator.resolveSelfFundVaults(input.selfFundVaults),
                sgFilter: Validator.resolveSgFilters(input.sgFilter),
                maxRatio: Validator.resolveBool(
                    input.maxRatio,
                    "expected a boolean value for maxRatio",
                    true,
                ),
                roundTrigger: RoundTrigger.resolve(input.roundTrigger),
                poolUpdateInterval: Validator.resolveNumericValue(
                    input.poolUpdateInterval,
                    INT_PATTERN,
                    "invalid poolUpdateInterval value, must be an integer greater than equal to 0",
                    "0",
                ),
                gasCoveragePercentage: Validator.resolveNumericValue(
                    input.gasCoveragePercentage,
                    INT_PATTERN,
                    "invalid gas coverage percentage, must be an integer greater than equal to 0", //
                    "100",
                    true,
                ),
                txGas: Validator.resolveNumericValue(
                    input.txGas,
                    /^[0-9]+%?$/,
                    "invalid txGas value, must be an integer greater than zero optionally with appended percentage sign to apply as percentage to original gas", //
                    undefined,
                    true,
                ),
                quoteGas: BigInt(
                    Validator.resolveNumericValue(
                        input.quoteGas,
                        INT_PATTERN,
                        "invalid quoteGas value, must be an integer greater than equal to 0",
                        "1000000",
                        true,
                    ),
                ),
                botMinBalance: Validator.resolveNumericValue(
                    input.botMinBalance,
                    FLOAT_PATTERN,
                    "invalid bot min balance, it should be an number greater than equal to 0",
                    undefined,
                    true,
                    (botMinBalance) =>
                        assert(
                            typeof botMinBalance !== "undefined",
                            "invalid bot min balance, it should be an number greater than equal to 0",
                        ),
                ),
                gasLimitMultiplier: Validator.resolveNumericValue(
                    input.gasLimitMultiplier,
                    INT_PATTERN,
                    "invalid gasLimitMultiplier value, must be an integer greater than 0",
                    "100",
                    undefined,
                    (gasLimitMultiplier) =>
                        assert(
                            gasLimitMultiplier > 0,
                            "invalid gasLimitMultiplier value, must be an integer greater than 0",
                        ),
                ),
                timeout: Validator.resolveNumericValue(
                    input.timeout,
                    INT_PATTERN,
                    "invalid timeout, must be an integer greater than 0",
                    "15000",
                    undefined,
                    (timeout) =>
                        assert(timeout > 0, "invalid timeout, must be an integer greater than 0"),
                ),
                maxConcurrency: Validator.resolveNumericValue(
                    input.maxConcurrency,
                    INT_PATTERN,
                    "failed to resolve max concurrency value, must be an integer greater than 0",
                    "1",
                    false,
                    (resolvedValue) =>
                        assert(
                            !isNaN(resolvedValue) && resolvedValue > 0,
                            "invalid max concurrency, must be an integer greater than 0",
                        ),
                ),
                orderbookTradeTypes: {
                    router: Validator.resolveAddressSet(
                        input.orderbookTradeTypes?.router,
                        "invalid orderbookTradeTypes.router, expected an array of orderbook addresses",
                    ),
                    interOrderbook: Validator.resolveAddressSet(
                        input.orderbookTradeTypes?.interOrderbook,
                        "invalid orderbookTradeTypes.interOrderbook, expected an array of orderbook addresses",
                    ),
                    intraOrderbook: Validator.resolveAddressSet(
                        input.orderbookTradeTypes?.intraOrderbook,
                        "invalid orderbookTradeTypes.intraOrderbook, expected an array of orderbook addresses",
                    ),
                    raindexRouter: Validator.resolveAddressSet(
                        input.orderbookTradeTypes?.raindexRouter,
                        "invalid orderbookTradeTypes.raindexRouter, expected an array of orderbook addresses",
                    ),
                },
                skipSweep: Validator.resolveAddressSet(
                    input.skipSweep,
                    "invalid skip sweep list, expected an array of token addresses",
                ),
                headroom:
                    Validator.resolveNumericValue(
                        input.headroom,
                        FLOAT_PATTERN,
                        "invalid headroom value, must be a number greater than equal to 0",
                        "2.5",
                    ) + 100,
                sweepWalletTime: Validator.resolveNumericValue(
                    input.sweepWalletTime,
                    INT_PATTERN,
                    "invalid sweepWalletTime, must be an integer greater than equal to 0",
                    "0",
                    undefined,
                    (sweepWalletTime) =>
                        assert(
                            sweepWalletTime >= 0,
                            "invalid sweepWalletTime, must be an integer greater than equal to 0",
                        ),
                ),
                convertToGasTime: Validator.resolveNumericValue(
                    input.convertToGasTime,
                    INT_PATTERN,
                    "invalid convertToGasTime, must be an integer greater than equal to 0",
                    "0",
                    undefined,
                    (convertToGasTime) =>
                        assert(
                            convertToGasTime >= 0,
                            "invalid convertToGasTime, must be an integer greater than equal to 0",
                        ),
                ),
                rotateMultiWallet: Validator.resolveBool(
                    input.rotateMultiWallet,
                    "expected a boolean value for rotateMultiWallet",
                    false,
                ),
                txType: TxType.resolve(input.txType),
                gasFeeBlockInterval: Validator.resolveNumericValue(
                    input.gasFeeBlockInterval,
                    INT_PATTERN,
                    "invalid gasFeeBlockInterval value, must be an integer greater than 0",
                    "10",
                    undefined,
                    (gasFeeBlockInterval) =>
                        assert(
                            gasFeeBlockInterval > 0,
                            "invalid gasFeeBlockInterval value, must be an integer greater than 0",
                        ),
                ),
                priorityFeePercentiles: Validator.resolvePercentiles(
                    input.priorityFeePercentiles,
                    "priorityFeePercentiles",
                    [75],
                ),
                maxFeeBaseFeeMultiplier: Validator.resolveNumericValue(
                    input.maxFeeBaseFeeMultiplier,
                    FLOAT_PATTERN,
                    "invalid maxFeeBaseFeeMultiplier value, must be a number greater than or equal to 1",
                    "2",
                    undefined,
                    (maxFeeBaseFeeMultiplier) =>
                        assert(
                            maxFeeBaseFeeMultiplier >= 1,
                            "invalid maxFeeBaseFeeMultiplier value, must be a number greater than or equal to 1",
                        ),
                ),
                priorityFeeMultiplier: Validator.resolveNumericValue(
                    input.priorityFeeMultiplier,
                    FLOAT_PATTERN,
                    "invalid priorityFeeMultiplier value, must be a number greater than 0",
                    "1",
                    undefined,
                    (priorityFeeMultiplier) =>
                        assert(
                            priorityFeeMultiplier > 0,
                            "invalid priorityFeeMultiplier value, must be a number greater than 0",
                        ),
                ),
                blockTime: Validator.resolveNumericValue(
                    input.blockTime,
                    INT_PATTERN,
                    "invalid blockTime value, must be an integer greater than 0",
                    undefined,
                    undefined,
                    (blockTime) =>
                        assert(
                            typeof blockTime !== "undefined" && blockTime > 0,
                            "blockTime is required, must be an integer greater than 0",
                        ),
                ),
                txTimeout: Validator.resolveNumericValue(
                    input.txTimeout,
                    INT_PATTERN,
                    "invalid txTimeout value, must be an integer greater than 0",
                    undefined,
                    undefined,
                    (txTimeout) =>
                        assert(
                            typeof txTimeout === "undefined" || txTimeout > 0,
                            "invalid txTimeout value, must be an integer greater than 0",
                        ),
                ),
                callBlockTag: CallBlockTag.resolve(input.callBlockTag),
                routerPartialFallback: Validator.resolveBool(
                    input.routerPartialFallback,
                    "expected a boolean value for routerPartialFallback",
                    true,
                ),
                routerSecondaryRouteTry: Validator.resolveRouterSecondaryRouteTry(
                    input.routerSecondaryRouteTry,
                ),
                dryrunGasCache: Validator.resolveBool(
                    input.dryrunGasCache,
                    "expected a boolean value for dryrunGasCache",
                    false,
                ),
                dryrunGasCacheResetTime: Validator.resolveNumericValue(
                    input.dryrunGasCacheResetTime,
                    INT_PATTERN,
                    "invalid dryrunGasCacheResetTime value, must be an integer greater than 0",
                    "60",
                    undefined,
                    (dryrunGasCacheResetTime) =>
                        assert(
                            dryrunGasCacheResetTime > 0,
                            "invalid dryrunGasCacheResetTime value, must be an integer greater than 0",
                        ),
                ),
                dustGasCostMultiplier: Validator.resolveNumericValue(
                    input.dustGasCostMultiplier,
                    FLOAT_PATTERN,
                    "invalid dustGasCostMultiplier value, must be a number greater than or equal to 0",
                    "1",
                    undefined,
                    (dustGasCostMultiplier) =>
                        assert(
                            dustGasCostMultiplier >= 0,
                            "invalid dustGasCostMultiplier value, must be a number greater than or equal to 0",
                        ),
                ),
                dustUsdThreshold: Validator.resolveNumericValue(
                    input.dustUsdThreshold,
                    FLOAT_PATTERN,
                    "invalid dustUsdThreshold value, must be a number greater than or equal to 0",
                    "0",
                    undefined,
                    (dustUsdThreshold) =>
                        assert(
                            dustUsdThreshold >= 0,
                            "invalid dustUsdThreshold value, must be a number greater than or equal to 0",
                        ),
                ),
                snapTx: Validator.resolveBool(
                    input.snapTx,
                    "expected a boolean value for snapTx",
                    false,
                ),
                snapTxThresholdUsd: parseUnits(
                    Validator.resolveNumericValue(
                        input.snapTxThresholdUsd,
                        FLOAT_PATTERN,
                        "invalid snapTxThresholdUsd value, must be a number greater than or equal to 0",
                        "0",
                        true,
                        (value) =>
                            assert(
                                Number(value) >= 0,
                                "invalid snapTxThresholdUsd value, must be a number greater than or equal to 0",
                            ),
                    ),
                    18,
                ),
                dustOrderCheck: Validator.resolveBool(
                    input.dustOrderCheck,
                    "expected a boolean value for dustOrderCheck",
                    true,
                ),
                strictMaxOwnerProfileCheck: Validator.resolveBool(
                    input.strictMaxOwnerProfileCheck,
                    "expected a boolean value for strictMaxOwnerProfileCheck",
                    false,
                ),
                strictMaxOwnerProfilePartialTradeSizeCheck: Validator.resolveBool(
                    input.strictMaxOwnerProfilePartialTradeSizeCheck,
                    "expected a boolean value for strictMaxOwnerProfilePartialTradeSizeCheck",
                    false,
                ),
                checkWalletBalanceTime: Validator.resolveNumericValue(
                    input.checkWalletBalanceTime,
                    INT_PATTERN,
                    "invalid checkWalletBalanceTime, must be an integer greater than equal to  0",
                    "15",
                    undefined,
                    (checkWalletBalanceTime) =>
                        assert(
                            checkWalletBalanceTime >= 0,
                            "invalid checkWalletBalanceTime, must be an integer greater than equal to  0",
                        ),
                ),
                oracleMarketHours: Validator.resolveOracleMarketHours(input.oracleMarketHours),
            } as AppOptions);
        } catch (error: any) {
            if (error instanceof AppOptionsError) {
                return Result.err(error);
            } else {
                return Result.err(
                    new AppOptionsError(
                        "Failed to create AppOptions from the given input",
                        AppOptionsErrorType.AppOptionsValidationError,
                        error,
                    ),
                );
            }
        }
    }

    export function isMaxOwnerProfile(
        owner: string,
        ownerProfile?: Record<string, number>,
    ): boolean {
        const o = owner.toLowerCase();
        return !!ownerProfile && !!ownerProfile[o] && ownerProfile[o] === Number.MAX_SAFE_INTEGER;
    }
}

/** The block tags that eth_call and eth_estimateGas rpc calls can run against */
export enum CallBlockTag {
    Latest = "latest",
    Earliest = "earliest",
    Pending = "pending",
    Safe = "safe",
    Finalized = "finalized",
}
export namespace CallBlockTag {
    /** The list of all possible call block tags */
    export const all: CallBlockTag[] = Object.values(CallBlockTag).filter(
        (v): v is CallBlockTag => typeof v === "string",
    );

    /**
     * Resolves the call block tag from the config input, case insensitive, undefined
     * when unset so the viem client default applies, throws for an unknown tag
     * @param input - The config input value, a plain value or an env reference
     */
    export function resolve(input: any): CallBlockTag | undefined {
        const tag = readValue(input).value;
        if (tag === undefined || tag === null || tag === "") return undefined;
        const lowered = typeof tag === "string" ? tag.toLowerCase() : tag;
        assert(
            typeof lowered === "string" && all.includes(lowered as CallBlockTag),
            new AppOptionsError(
                `expected either of ${all.join(", ")} for callBlockTag`,
                AppOptionsErrorType.AppOptionsValidationError,
            ),
        );
        return lowered as CallBlockTag;
    }

    /**
     * Returns the block tag param for eth_call and eth_estimateGas from the app
     * options, to be spread into the call params, empty when no tag is configured
     * so the viem client default (usually latest) applies
     * @param options - The app options
     */
    export function getCallBlockTag(options?: AppOptions): { blockTag?: CallBlockTag } {
        return options?.callBlockTag ? { blockTag: options.callBlockTag } : {};
    }
}

/** The types of the arb transactions, see AppOptions.txType */
export enum TxType {
    Eip1559 = "eip1559",
    Legacy = "legacy",
}
export namespace TxType {
    /** The list of all tx types */
    export const all: TxType[] = Object.values(TxType).filter(
        (v): v is TxType => typeof v === "string",
    );

    /**
     * Resolves the tx type from the config input, case insensitive, eip1559 when
     * unset, throws for an unknown type
     * @param input - The config input value, a plain value or an env reference
     */
    export function resolve(input: any): TxType {
        const value = readValue(input).value;
        if (value === undefined || value === null || value === "") return TxType.Eip1559;
        const lowered = typeof value === "string" ? value.toLowerCase() : value;
        assert(
            typeof lowered === "string" && all.includes(lowered as TxType),
            new AppOptionsError(
                `expected either of ${all.join(", ")} for txType`,
                AppOptionsErrorType.AppOptionsValidationError,
            ),
        );
        return lowered as TxType;
    }
}

/** What the interval of the round trigger counts, see AppOptions.roundTrigger */
export enum RoundTriggerMode {
    /** The next round starts once the interval, in ms, passed after the round */
    Time = "time",
    /** The next round starts on the sealed block the interval, in blocks, past the one the round ran at */
    Block = "block",
}
export namespace RoundTriggerMode {
    /** The list of all round trigger modes */
    export const all: RoundTriggerMode[] = Object.values(RoundTriggerMode).filter(
        (v): v is RoundTriggerMode => typeof v === "string",
    );
}

/** What starts the next round, see AppOptions.roundTrigger */
export type RoundTrigger = {
    /** What the interval counts, time or sealed blocks */
    mode: RoundTriggerMode;
    /** The ms to wait after the round in the time mode, the sealed blocks past the one the round ran at in the block mode */
    interval: number;
};
export namespace RoundTrigger {
    /**
     * Resolves the round trigger from the config input, both fields are
     * required and have no default, the mode case insensitive, throws for an
     * unknown one, the interval an integer, 0 or more in the time mode and 1
     * or more in the block mode
     * @param input - The config input value, a map of mode and interval, each a plain value or an env reference
     */
    export function resolve(input: any): RoundTrigger {
        const modes = RoundTriggerMode.all.join(", ");
        const value = readValue(input?.mode).value;
        assert(
            value !== undefined && value !== null && value !== "",
            new AppOptionsError(
                `roundTrigger.mode is required, expected either of ${modes}`,
                AppOptionsErrorType.AppOptionsValidationError,
            ),
        );
        const lowered = typeof value === "string" ? value.toLowerCase() : value;
        assert(
            typeof lowered === "string" &&
                RoundTriggerMode.all.includes(lowered as RoundTriggerMode),
            new AppOptionsError(
                `expected either of ${modes} for roundTrigger.mode`,
                AppOptionsErrorType.AppOptionsValidationError,
            ),
        );
        const mode = lowered as RoundTriggerMode;
        const isBlock = mode === RoundTriggerMode.Block;
        const exception = isBlock
            ? "invalid roundTrigger.interval value, must be an integer greater than 0 in the block mode"
            : "invalid roundTrigger.interval value, must be an integer greater than equal to 0 in the time mode";
        const interval = Validator.resolveNumericValue(
            input?.interval,
            INT_PATTERN,
            exception,
            undefined,
            undefined,
            (interval) => {
                assert(
                    interval !== undefined,
                    "roundTrigger.interval is required, the ms after the round in the time mode or the sealed blocks in the block mode",
                );
                assert(!isBlock || interval > 0, exception);
            },
        );
        return { mode, interval: interval as number };
    }
}
