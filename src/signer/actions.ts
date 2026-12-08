import { RpcState } from "../rpc";
import { SharedState } from "../state";
import { publicActionsL2 } from "viem/op-stack";
import { CallBlockTag } from "../config";
import { RainSolverSigner, EstimateGasCostResult } from ".";
import { Result, promiseTimeout, raceFirstOk, sleep } from "../common";
import {
    Chain,
    HDAccount,
    keccak256,
    PrivateKeyAccount,
    EstimateGasParameters,
    SendTransactionParameters,
    TransactionReceipt,
    WaitForTransactionReceiptTimeoutError,
} from "viem";
import { toUsdValue } from "../math";

/**
 * Error messages of a node that already holds the transaction, ie a broadcast
 * copy of the same signed transaction landed on it through another rpc first,
 * or the transaction already got mined by the time the copy arrived
 */
const ALREADY_KNOWN_ERRORS = [
    "already known",
    "already exists",
    "already_exists",
    "alreadyknown",
    "known transaction",
    "already imported",
    "nonce too low",
];

/** The send error messages that name the nonce of the tx, a stale cached nonce is the likely cause */
const NONCE_ERRORS = ["nonce too low", "nonce too high", "invalid nonce"];

/** The message of a send error, lowercased */
function sendErrorMessage(error: any): string {
    return String(error?.details ?? error?.shortMessage ?? error?.message ?? error).toLowerCase();
}

/** Determines if the given send error means the node already holds the transaction */
export function isAlreadyKnownTxError(error: any): boolean {
    const msg = sendErrorMessage(error);
    return ALREADY_KNOWN_ERRORS.some((v) => msg.includes(v));
}

/** Determines if the given send error names the nonce of the tx */
export function isNonceError(error: any): boolean {
    const msg = sendErrorMessage(error);
    return NONCE_ERRORS.some((v) => msg.includes(v));
}

/** Represents a sent transaction with hash and wait for receipt method */
export type SentTransaction = {
    hash: `0x${string}`;
    wait: () => Promise<TransactionReceipt>;
};

/**
 * Custom actions that extend the viem client functionality, these actions add transaction
 * management, gas estimation, and state handling capabilities specifically for the RainSolver
 * system.
 *
 * @example
 * ```ts
 * const signer = createClient({
 *   chain: baseSepolia,
 *   transport: http(),
 * }).extend(RainSolverSignerActions).signer;
 *
 * const tx = await signer.sendTx({
 *   to: "0x1234567890123456789012345678901234567890",
 *   value: parseEther("0.001"),
 * });
 *
 * // get the associated write signer
 * const writeSigner = signer.toWriteSigner();
 */
export type RainSolverSignerActions<
    account extends HDAccount | PrivateKeyAccount = HDAccount | PrivateKeyAccount,
> = {
    /** A SharedState instance containing shared configuration and state */
    state: SharedState;

    /** The lock of the wallet while a tx of it is in flight, taken by processTransaction before the tx goes out and by sendTx once a tx is in flight, released by the receipt wait or a send that fails for good once no other tx of the wallet is in flight, WalletManager.getFreeSigner prefers the wallets with no lock */
    busy: boolean;

    /** Gets the current balance of the signer's account */
    getSelfBalance: () => Promise<bigint>;

    /**
     * Sends a transaction to the network and returns its hash
     * @param tx - The transaction parameters
     */
    sendTx: (tx: SendTransactionParameters<Chain, account>) => Promise<SentTransaction>;

    /**
     * Estimates the total gas cost for a transaction
     * For L2 chains, includes both L1 and L2 gas costs
     * @param tx - The transaction parameters to estimate
     */
    estimateGasCost: (tx: EstimateGasParameters<Chain>) => Promise<EstimateGasCostResult>;

    /**
     * Returns the associated write signer of this signer which basically is the same wallet
     * signer but configured to use the state's write rpc(s) to interact with evm network, this
     * is manily used for sending transactions or in other words performing write transactions
     * with specified write rpc(s) that usually are the ones that provide protection against
     * MEV attacks and dont suite read calls as they are paid or have high ratelimit
     * */
    asWriteSigner: () => RainSolverSigner<account>;

    /**
     * Waits for a transaction receipt by looking it up once per new block until it's
     * available or a timeout occurs, the new blocks are observed through the state's
     * block number watcher.
     * This method does not leak memory as the viem's default `waitForTransactionReceipt` method.
     * @param hash - The transaction hash to get the receipt for
     * @param timeout - The timeout in ms (default is the configured txTimeout, else max of 3 times the configured block time and 5s)
     * @param pollingInterval - The interval (in ms) the block number is checked at a fifth of (default is the configured block time)
     * @returns Resolves with the transaction receipt or rejects with timeout error
     */
    waitForReceipt: (params: {
        hash: `0x${string}`;
        timeout?: number;
        pollingInterval?: number;
    }) => Promise<TransactionReceipt>;
};

export namespace RainSolverSignerActions {
    export function fromSharedState(state: SharedState): () => RainSolverSignerActions {
        return () => ({
            state,
            busy: false,
            sendTx(tx) {
                return sendTx(this as RainSolverSigner, tx);
            },
            getSelfBalance() {
                return getSelfBalance(this as RainSolverSigner);
            },
            estimateGasCost(tx) {
                return estimateGasCost(this as RainSolverSigner, tx);
            },
            asWriteSigner() {
                return getWriteSignerFrom(this as RainSolverSigner);
            },
            waitForReceipt(params) {
                return tryGetReceipt(
                    this as RainSolverSigner,
                    params.hash,
                    params.timeout,
                    params.pollingInterval,
                );
            },
        });
    }
}

/**
 * Determines if the given tx has its gas limit and gas price (legacy or eip1559)
 * explicitly set, such a tx can be signed locally and sent as a raw tx without
 * any rpc call for populating its fields
 * @param tx - The transaction parameters
 */
export function hasExplicitGasParams(
    tx: SendTransactionParameters<Chain, HDAccount | PrivateKeyAccount>,
): boolean {
    return (
        typeof tx.gas === "bigint" &&
        (typeof tx.gasPrice === "bigint" || typeof tx.maxFeePerGas === "bigint")
    );
}

/**
 * A wrapper for viem sendTransactions that handles the nonce, locks the signer once
 * the tx is in flight and releases the lock when the send fails for good, nothing
 * here waits on the lock,
 * a tx with explicit gas limit and gas price is signed locally and broadcasted as
 * a raw tx (see broadcastTx), otherwise it is sent through viem sendTransaction
 * which populates the missing fields over rpc before signing. The nonce is reserved
 * from the state's nonce cache before the tx goes out (see NonceCache.consume). It is
 * fetched from the rpc only when the wallet has none cached. The retry sends the same
 * nonce, and a send that fails for good gives it back. The one exception is a send
 * error that names the nonce, then the cache is dropped and the retry fetches it again.
 * A sent tx stays in flight in the cache until its receipt wait settles (see
 * NonceCache.track).
 *
 * @param signer - The RainSolverSigner instance to use for sending the transaction
 * @param tx - The transaction parameters to send
 * @param retryDelay - Optional delay in milliseconds before retrying a failed transaction (default: 50ms)
 * @returns A Promise that resolves to the transaction hash
 * @throws Will throw if the transaction fails to send
 */
export async function sendTx(
    signer: RainSolverSigner,
    tx: SendTransactionParameters<Chain, HDAccount | PrivateKeyAccount>,
    retryDelay = 50,
): Promise<SentTransaction> {
    // the send goes out right away, a trade's caller locks the signer before it (see
    // processTransaction), the lock is released here when the send fails for good,
    // or by the receipt wait otherwise
    const { nonceCache } = signer.state;
    const address = signer.account.address;

    // set tx gas
    if (typeof tx.gas === "bigint") {
        tx.gas = getTxGas(signer.state, tx.gas);
    }

    // only a fully populated tx can be signed locally, the rest go
    // through viem sendTransaction that fills in the missing fields
    const canBroadcast = hasExplicitGasParams(tx);

    // the nonce is reserved before the tx goes out, so the send yielding on the rpc
    // cannot hand the same nonce to a concurrent send of the same wallet, it is
    // reserved once and the retry sends it again, so a failed first attempt leaves
    // no gap before a nonce a concurrent send reserved meanwhile
    let nonce: number | undefined;
    async function send() {
        const reserved = (nonce ??= await nonceCache.consume(signer));
        try {
            const hash = canBroadcast
                ? await broadcastTx(signer, { ...(tx as any), nonce: reserved })
                : await signer.sendTransaction({ ...(tx as any), nonce: reserved });
            // in flight now, the wallet is locked until its receipt wait settles, the
            // settle of another tx of it may have freed it while this one was out
            nonceCache.track(address, hash);
            signer.busy = true;
            return hash;
        } catch (error) {
            // the error names the nonce, so the cached one is off, it is dropped and
            // the retry reserves a fresh one
            if (isNonceError(error)) {
                nonceCache.invalidate(address);
                nonce = undefined;
            }
            throw error;
        }
    }
    try {
        const hash = await send();
        const wait = () => tryGetReceipt(signer, hash);
        return { hash, wait };
    } catch (error) {
        await sleep(retryDelay); // wait for retryDelay time and retry once more
        try {
            const hash = await send();
            const wait = () => tryGetReceipt(signer, hash);
            return { hash, wait };
        } catch {
            // the send failed for good and did not use its nonce, so it goes back to
            // the cache, the wallet stays locked while another tx of it is in flight
            if (nonce !== undefined) nonceCache.release(address, nonce);
            signer.busy = nonceCache.inflightCount(address) > 0;
            throw error;
        }
    }
}

/**
 * Drops the cached nonce of the signer's address so its next transaction reads the
 * nonce over rpc, for when the cached nonce can be stale, ie after a transaction sent
 * outside of sendTx (eg writeContract)
 * @param signer - The RainSolverSigner instance
 */
export function resetNonce(signer: RainSolverSigner) {
    signer.state.nonceCache.invalidate(signer.account.address);
}

/**
 * Estimates the total gas cost for a transaction, including L2 gas costs and L1 fees if on a special L2 chain.
 * This function calculates:
 * - Base gas cost using the state's gas price, the base fee plus the tip in eip1559 mode
 * - L2 gas estimation for the transaction
 * - L1 gas fees if on an L2 chain like Arbitrum (gets L1 base fee and estimates L1 calldata cost)
 *
 * @param signer - The RainSolverSigner instance to use for estimation
 * @param tx - Transaction parameters to estimate gas for
 */
export async function estimateGasCost(
    signer: RainSolverSigner,
    tx: EstimateGasParameters<Chain>,
): Promise<EstimateGasCostResult> {
    const gasPrice = signer.state.gasPrice;
    const gas = await signer.estimateGas({
        ...tx,
        ...CallBlockTag.getCallBlockTag(signer.state.appOptions),
    } as any);
    const result: EstimateGasCostResult = {
        gas,
        gasPrice,
        l1GasPrice: 0n,
        l1Cost: 0n,
        totalGasCost: gasPrice * gas,
    };
    if (signer.state.chainConfig.isSpecialL2) {
        try {
            let l1GasPrice;
            const l1Signer_ = signer.extend(publicActionsL2());
            if (typeof signer.state.l1GasPrice !== "bigint") {
                l1GasPrice = await l1Signer_.getL1BaseFee();
            }
            const l1Cost = await l1Signer_.estimateL1Fee({
                to: tx.to!,
                data: tx.data!,
            } as any);
            result.l1GasPrice = l1GasPrice ?? 0n;
            result.l1Cost = l1Cost;
            result.totalGasCost += l1Cost;
        } catch {}
    }
    if (signer.state.gasTokenUsdPrice) {
        result.totalGasCostUsd = toUsdValue(result.totalGasCost, signer.state.gasTokenUsdPrice);
    }
    return result;
}

/**
 * Applies the configured gas multiplier to a transaction's gas limit
 * @param state - The sharedstate instance
 * @param gas - The original gas limit to apply the multiplier to
 * @returns The adjusted gas limit after applying any configured multiplier
 */
export function getTxGas(state: SharedState, gas: bigint): bigint {
    if (state.transactionGas) {
        if (state.transactionGas.endsWith("%")) {
            const multiplier = BigInt(
                state.transactionGas.substring(0, state.transactionGas.length - 1),
            );
            return (gas * multiplier) / 100n;
        } else {
            return BigInt(state.transactionGas);
        }
    } else {
        return gas;
    }
}

/**
 * A wrapper for viem client `getBalance()` that gets native token balance of the signer's account.
 * @param signer - The RainSolverSigner instance to check the balance for
 */
export async function getSelfBalance(signer: RainSolverSigner) {
    return await signer.getBalance({ address: signer.account.address });
}

/**
 * Broadcasts the given fully populated transaction (nonce, gas, gas price, etc),
 * the tx is signed once locally, with no rpc call involved, and sent as raw tx
 * through the signer's own rpc pool, that is the write rpcs for a write signer
 * (asWriteSigner) and the read rpcs otherwise, with multi broadcast enabled and a
 * pool of more than one rpc, the raw tx is sent through every rpc of the pool at
 * the same time, the first accepted one settles the send while the rest keep going
 * in the background, a node that already got the tx through another rpc answers
 * with an already known error, which counts as accepted since the tx is the same,
 * when no rpc accepts, the first error is thrown, otherwise the raw tx is sent as
 * a single request through the signer's rotating transport
 * @param signer - The RainSolverSigner instance to send the transaction with
 * @param tx - The transaction to broadcast
 * @returns The transaction hash
 */
export async function broadcastTx(
    signer: RainSolverSigner,
    tx: SendTransactionParameters<Chain, HDAccount | PrivateKeyAccount>,
): Promise<`0x${string}`> {
    // sign locally with the signer's chain id, no rpc call is involved
    const chainId = signer.state.chainConfig.id ?? (await signer.getChainId());
    const serialized = await signer.account.signTransaction(
        { ...(tx as any), chainId },
        { serializer: signer.chain?.serializers?.transaction },
    );

    // the pool is the one the signer was built on, that is the write rpcs for
    // a write signer (asWriteSigner) and the read rpcs otherwise
    const rpcState = signer.transport?.rpcState as RpcState | undefined;
    if (!signer.state.appOptions?.multiBroadcast || !rpcState || rpcState.urls.length < 2) {
        // the answer of a send can get lost and the same tx go out again, by the
        // retry or by the transport trying the next rpc. A node that already holds
        // it has it in its pool, so the send counts. "nonce too low" means the nonce
        // is used, by this very tx that mined meanwhile or by another one, so the tx
        // is looked up by its hash, found means the send counts, else the nonce error
        // is the caller's
        return signer
            .sendRawTransaction({ serializedTransaction: serialized })
            .catch(async (error) => {
                const hash = keccak256(serialized);
                if (!isNonceError(error) && isAlreadyKnownTxError(error)) return hash;
                if (sendErrorMessage(error).includes("nonce too low")) {
                    // a failed lookup counts as not found
                    const found = await Promise.resolve()
                        .then(() => signer.state.client.getTransaction({ hash }))
                        .then(
                            () => true,
                            () => false,
                        );
                    if (found) return hash;
                }
                throw error;
            });
    }
    const hash = keccak256(serialized);

    const sends = rpcState.urls.map(async (url) => {
        try {
            // a fallback ws rpc gets its first request here maybe, its socket
            // opens through the shared opening, see RpcState.watchSocket
            rpcState.watchSocket(url);
            const transport = rpcState.transports[url]({
                chain: signer.chain,
                retryCount: 0,
                timeout: signer.state.rainSolverTransportConfig?.timeout,
            });
            const result = await transport.request({
                method: "eth_sendRawTransaction",
                params: [serialized],
            });
            return Result.ok<`0x${string}`, any>(result as `0x${string}`);
        } catch (error) {
            if (isAlreadyKnownTxError(error)) return Result.ok<`0x${string}`, any>(hash);
            return Result.err<`0x${string}`, any>(error);
        }
    });
    const pick = await raceFirstOk(sends);
    if (pick?.isOk()) return pick.value;

    // every rpc rejected the tx, all sends have settled at this point
    const results = await Promise.all(sends);
    throw results[0].isErr() ? results[0].error : new Error("failed to broadcast transaction");
}

/**
 * Get the associated write signer from the given signer and state, that is
 * basically the same signer wallet but configured with app's write rpc, the write
 * signer shares the busy state of the given signer, so the lock the caller took on
 * the wallet (see processTransaction) is the one a send through it releases when it
 * fails for good
 * @param signer - A RainSolverSigner instance
 * */
export function getWriteSignerFrom(signer: RainSolverSigner): RainSolverSigner {
    // if state doesnt have write rpc configured, return the signer as is
    if (!signer.state.writeRpc) return signer;
    const writeSigner = RainSolverSigner.create(signer.account, signer.state, true);
    Object.defineProperty(writeSigner, "busy", {
        get: () => signer.busy,
        set: (busy: boolean) => (signer.busy = busy),
    });
    return writeSigner;
}

/**
 * Tries to get the transaction receipt for a given transaction hash.
 * this method does not leak memory as the viem's default `waitForTransactionReceipt`
 * method, the receipt is looked up once per new block, that is whenever the state's
 * block number (kept up-to-date by the block number watcher) has advanced since the
 * last lookup, the block number is checked at a fifth of the polling interval, so a
 * lookup follows a new block by that much at most, a failed wait resets the
 * signer's cached nonce to the chain's mined tx count, see NonceCache.refresh
 * @param signer - The RainSolverSigner instance
 * @param hash - The transaction hash
 * @param timeout - The timeout in ms (default is the configured txTimeout, else max of 3 times the configured block time and 5s)
 * @param pollingInterval - The interval (in ms) the block number is checked at max of a fifth of blocktime and 300ms (default is the configured block time)
 */
export async function tryGetReceipt(
    signer: RainSolverSigner,
    hash: `0x${string}`,
    timeout = signer.state.appOptions.txTimeout ??
        Math.max(3 * signer.state.appOptions.blockTime, 5000),
    pollingInterval = signer.state.appOptions.blockTime,
): Promise<TransactionReceipt> {
    // the poll loop runs only while the wait is unsettled, so a timed out
    // wait does not keep polling the receipt in the background
    let active = true;
    try {
        // ping "getTransactionReceipt" once per new block until "success" or "timeout"
        const result = await promiseTimeout(
            (async () => {
                const tick = Math.max(Math.floor(pollingInterval / 5), 300);
                let lastBlockNumber = signer.state.blockNumber;
                while (active) {
                    await sleep(tick);
                    if (!active) break;
                    const blockNumber = signer.state.blockNumber;
                    if (blockNumber <= lastBlockNumber) continue;
                    lastBlockNumber = blockNumber;
                    try {
                        return await signer.state.client.getTransactionReceipt({ hash });
                    } catch {
                        // ignore errors and continue polling until timeout or success
                        continue;
                    }
                }
                // only reached once the wait has already timed out
                return undefined as unknown as TransactionReceipt;
            })(),
            timeout,
            new WaitForTransactionReceiptTimeoutError({ hash }),
        );
        // free the signer after transaction state is concluded (to not cause nonce
        // conflicts), it stays locked while another tx of it is in flight
        const inflight = signer.state.nonceCache.settle(signer.account.address, hash);
        signer.busy = inflight > 0;
        return result;
    } catch (error) {
        // the tx did not mine, so the cached next nonce is off, reset it to the chain's
        // mined tx count before the wallet is freed, so the next send replaces a stuck
        // tx or takes the nonce of a dropped one, see NonceCache.refresh, when the reset
        // fails the cache is dropped and the next send fetches it itself
        const { nonceCache } = signer.state;
        const address = signer.account.address;
        nonceCache.settle(address, hash);
        await nonceCache.refresh(signer).catch(() => resetNonce(signer));
        // free the signer after transaction state is concluded (to not cause nonce
        // conflicts), counted again, as other txs of it may have settled meanwhile
        signer.busy = nonceCache.inflightCount(address) > 0;
        throw error;
    } finally {
        active = false;
    }
}
