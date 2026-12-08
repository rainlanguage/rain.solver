import { RpcState } from "../rpc";
import * as common from "../common";
import { SharedState } from "../state";
import { NonceCache } from "./nonce";
import { RainSolverSigner } from "./index";
import { publicActionsL2 } from "viem/op-stack";
import { privateKeyToAccount } from "viem/accounts";
import { keccak256, WaitForTransactionReceiptTimeoutError } from "viem";
import { describe, it, expect, vi, beforeEach, Mock } from "vitest";
import {
    sendTx,
    getTxGas,
    resetNonce,
    broadcastTx,
    isNonceError,
    hasExplicitGasParams,
    tryGetReceipt,
    getSelfBalance,
    estimateGasCost,
    getWriteSignerFrom,
    isAlreadyKnownTxError,
    RainSolverSignerActions,
} from "./actions";

vi.mock("viem/op-stack", () => ({
    publicActionsL2: vi.fn(),
}));

describe("Test RainSolverSignerActions", () => {
    it("should correctly create actions using fromSharedState()", () => {
        const mockSharedState = {
            watchedTokens: new Map([
                ["0xtoken1", { address: "0xtoken1", symbol: "TKN1", decimals: 18 }],
                ["0xtoken2", { address: "0xtoken2", symbol: "TKN2", decimals: 6 }],
            ]),
        } as SharedState;

        const actions = RainSolverSignerActions.fromSharedState(mockSharedState)();

        expect(actions.state).toBe(mockSharedState);
        expect(actions.busy).toBe(false);
        expect(typeof actions.sendTx).toBe("function");
        expect(typeof actions.getSelfBalance).toBe("function");
        expect(typeof actions.estimateGasCost).toBe("function");
        expect(typeof actions.asWriteSigner).toBe("function");
        expect(typeof actions.waitForReceipt).toBe("function");
    });
});

describe("Test sendTx", () => {
    let mockSigner: RainSolverSigner;
    const mockTx = {
        to: "0xdestination" as `0x${string}`,
        data: "0xdata" as `0x${string}`,
        gas: 100000n,
        gasPrice: 20000000000n,
    };

    beforeEach(() => {
        mockSigner = {
            busy: false,
            chain: { id: 1 },
            account: {
                address: "0xsender",
                signTransaction: vi.fn().mockResolvedValue("0xserialized"),
            },
            state: {
                gasPrice: 20000000000n,
                chainConfig: {
                    id: 1,
                    isSpecialL2: false,
                },
                l1GasPrice: undefined,
                nonceCache: new NonceCache(),
            },
            getTransactionCount: vi.fn().mockResolvedValue(5),
            sendTransaction: vi.fn(),
            sendRawTransaction: vi.fn().mockResolvedValue("0xhash"),
            estimateGas: vi.fn().mockResolvedValue(100000n),
        } as unknown as RainSolverSigner;

        vi.clearAllMocks();
    });

    describe("multi broadcast", () => {
        const serialized = "0x02abcd" as `0x${string}`;
        let request1: Mock;
        let request2: Mock;

        beforeEach(() => {
            request1 = vi.fn();
            request2 = vi.fn();
            (mockSigner as any).chain = { id: 8453 };
            (mockSigner.state as any).chainConfig.id = 8453;
            (mockSigner as any).account.signTransaction = vi.fn().mockResolvedValue(serialized);
            (mockSigner.state as any).appOptions = { multiBroadcast: true };
            (mockSigner.state as any).rainSolverTransportConfig = { timeout: 1234 };
            (mockSigner as any).transport = {
                rpcState: {
                    watchSocket: vi.fn(),
                    urls: ["https://rpc1", "https://rpc2"],
                    transports: {
                        "https://rpc1": vi.fn().mockReturnValue({ request: request1 }),
                        "https://rpc2": vi.fn().mockReturnValue({ request: request2 }),
                    },
                },
            };
        });

        it("should sign once and send the raw tx through every rpc, taking the first accepted", async () => {
            request1.mockImplementation(
                () => new Promise((resolve) => setTimeout(() => resolve("0xhash"), 50)),
            );
            request2.mockResolvedValue("0xhash");

            const { hash } = await sendTx(mockSigner, mockTx);

            expect(hash).toBe("0xhash");
            expect(mockSigner.sendRawTransaction).not.toHaveBeenCalled();
            expect(mockSigner.account.signTransaction).toHaveBeenCalledTimes(1);
            expect(mockSigner.account.signTransaction).toHaveBeenCalledWith(
                { ...mockTx, nonce: 5, chainId: 8453 },
                { serializer: undefined },
            );
            const rpcState = (mockSigner as any).transport.rpcState;
            expect(rpcState.transports["https://rpc1"]).toHaveBeenCalledWith({
                chain: mockSigner.chain,
                retryCount: 0,
                timeout: 1234,
            });
            // each rpc of the pool, a fallback one too, gets its socket opened before its send
            expect(rpcState.watchSocket.mock.calls).toEqual([["https://rpc1"], ["https://rpc2"]]);
            for (const request of [request1, request2]) {
                expect(request).toHaveBeenCalledTimes(1);
                expect(request).toHaveBeenCalledWith({
                    method: "eth_sendRawTransaction",
                    params: [serialized],
                });
            }
        });

        it("should count an already known error as accepted with the local hash", async () => {
            request1.mockRejectedValue(new Error("already known"));
            request2.mockRejectedValue({ details: "nonce too low" });

            const { hash } = await sendTx(mockSigner, mockTx);

            expect(hash).toBe(keccak256(serialized));
            expect(mockSigner.sendRawTransaction).not.toHaveBeenCalled();
        });

        it("should throw the first error when every rpc rejects the tx", async () => {
            const error1 = new Error("insufficient funds");
            request1.mockRejectedValue(error1);
            request2.mockRejectedValue(new Error("gas too low"));

            // sendTx retries the send once before giving up
            await expect(sendTx(mockSigner, mockTx, 10)).rejects.toThrow(error1);
            expect(request1).toHaveBeenCalledTimes(2);
            expect(request2).toHaveBeenCalledTimes(2);
            expect(mockSigner.busy).toBe(false);
        });

        it("should use the signer's own pool, so a write signer broadcasts through the write rpcs only", async () => {
            // the state has write rpcs, but the pool is the one the signer was
            // built on, which for a write signer is the write rpcs themselves
            (mockSigner.state as any).writeRpc = {
                urls: ["https://write1", "https://write2"],
                transports: {
                    "https://write1": vi.fn().mockReturnValue({ request: vi.fn() }),
                    "https://write2": vi.fn().mockReturnValue({ request: vi.fn() }),
                },
            };
            request1.mockResolvedValue("0xhash");
            request2.mockResolvedValue("0xhash");

            const { hash } = await sendTx(mockSigner, mockTx);

            expect(hash).toBe("0xhash");
            expect(request1).toHaveBeenCalledTimes(1);
            expect(request2).toHaveBeenCalledTimes(1);
            const writeRpc = (mockSigner.state as any).writeRpc;
            expect(writeRpc.transports["https://write1"]).not.toHaveBeenCalled();
            expect(writeRpc.transports["https://write2"]).not.toHaveBeenCalled();
        });

        it("should send the raw tx through the signer transport when disabled or with a single rpc", async () => {
            (mockSigner.state as any).appOptions.multiBroadcast = false;
            await sendTx(mockSigner, mockTx);
            expect(mockSigner.sendRawTransaction).toHaveBeenCalledTimes(1);
            expect(mockSigner.sendRawTransaction).toHaveBeenCalledWith({
                serializedTransaction: serialized,
            });
            expect(request1).not.toHaveBeenCalled();

            (mockSigner.state as any).appOptions.multiBroadcast = true;
            (mockSigner as any).transport.rpcState.urls = ["https://rpc1"];
            mockSigner.busy = false;
            await sendTx(mockSigner, mockTx);
            expect(mockSigner.sendRawTransaction).toHaveBeenCalledTimes(2);
            expect(request1).not.toHaveBeenCalled();
            expect(mockSigner.sendTransaction).not.toHaveBeenCalled();
        });
    });

    it("should successfully send a transaction on first attempt", async () => {
        const { hash: txHash, wait } = await sendTx(mockSigner, mockTx);

        expect(mockSigner.getTransactionCount).toHaveBeenCalledWith({
            address: "0xsender",
            blockTag: "latest",
        });
        // signed locally with the signer chain id and sent as raw tx
        expect(mockSigner.account.signTransaction).toHaveBeenCalledWith(
            { ...mockTx, nonce: 5, chainId: 1 },
            { serializer: undefined },
        );
        expect(mockSigner.sendRawTransaction).toHaveBeenCalledWith({
            serializedTransaction: "0xserialized",
        });
        expect(mockSigner.sendTransaction).not.toHaveBeenCalled();
        expect(txHash).toBe("0xhash");
        expect(mockSigner.busy).toBe(true); // in flight until its receipt wait settles
        expect(wait).toBeTypeOf("function");
    });

    it("should send through viem sendTransaction when gas limit is not set", async () => {
        (mockSigner.sendTransaction as Mock).mockResolvedValue("0xviemhash");
        const tx = { to: mockTx.to, value: 1n };
        const { hash: txHash, wait } = await sendTx(mockSigner, tx as any);

        expect(mockSigner.sendTransaction).toHaveBeenCalledTimes(1);
        expect(mockSigner.sendTransaction).toHaveBeenCalledWith({ ...tx, nonce: 5 });
        expect(mockSigner.account.signTransaction).not.toHaveBeenCalled();
        expect(mockSigner.sendRawTransaction).not.toHaveBeenCalled();
        expect(txHash).toBe("0xviemhash");
        expect(mockSigner.busy).toBe(true); // in flight until its receipt wait settles
        expect(wait).toBeTypeOf("function");
    });

    it("should send through viem sendTransaction when gas price is not set", async () => {
        (mockSigner.sendTransaction as Mock).mockResolvedValue("0xviemhash");
        const tx = { to: mockTx.to, data: mockTx.data, gas: 100000n };
        const { hash: txHash } = await sendTx(mockSigner, tx as any);

        expect(mockSigner.sendTransaction).toHaveBeenCalledTimes(1);
        expect(mockSigner.sendTransaction).toHaveBeenCalledWith({ ...tx, nonce: 5 });
        expect(mockSigner.account.signTransaction).not.toHaveBeenCalled();
        expect(mockSigner.sendRawTransaction).not.toHaveBeenCalled();
        expect(txHash).toBe("0xviemhash");
    });

    it("should sign locally when gas limit and eip1559 max fee are set", async () => {
        const tx = { to: mockTx.to, data: mockTx.data, gas: 100000n, maxFeePerGas: 10n };
        const { hash: txHash } = await sendTx(mockSigner, tx as any);

        expect(mockSigner.sendTransaction).not.toHaveBeenCalled();
        expect(mockSigner.account.signTransaction).toHaveBeenCalledWith(
            { ...tx, nonce: 5, chainId: 1 },
            { serializer: undefined },
        );
        expect(mockSigner.sendRawTransaction).toHaveBeenCalledTimes(1);
        expect(txHash).toBe("0xhash");
    });

    it("should retry through viem sendTransaction on failure", async () => {
        (mockSigner.sendTransaction as Mock)
            .mockRejectedValueOnce(new Error("First attempt failed"))
            .mockResolvedValueOnce("0xviemhash");
        const tx = { to: mockTx.to, value: 1n };
        const { hash: txHash } = await sendTx(mockSigner, tx as any, 10);

        expect(mockSigner.sendTransaction).toHaveBeenCalledTimes(2);
        expect(mockSigner.account.signTransaction).not.toHaveBeenCalled();
        expect(txHash).toBe("0xviemhash");
        expect(mockSigner.busy).toBe(true); // in flight until its receipt wait settles
    });

    it("should successfully send a transaction on second attempt", async () => {
        (mockSigner.sendRawTransaction as Mock)
            .mockRejectedValueOnce(new Error("First attempt failed"))
            .mockResolvedValueOnce("0xhash");
        const { hash: txHash, wait } = await sendTx(mockSigner, mockTx, 10);

        expect(mockSigner.getTransactionCount).toHaveBeenCalledTimes(1);
        expect(mockSigner.getTransactionCount).toHaveBeenCalledWith({
            address: "0xsender",
            blockTag: "latest",
        });
        expect(mockSigner.sendRawTransaction).toHaveBeenCalledTimes(2);
        // the failed send gave its nonce back, so the retry sends the same one
        for (const call of [1, 2]) {
            expect(mockSigner.account.signTransaction).toHaveBeenNthCalledWith(
                call,
                { ...mockTx, nonce: 5, chainId: 1 },
                { serializer: undefined },
            );
        }
        expect(txHash).toBe("0xhash");
        expect(mockSigner.busy).toBe(true); // in flight until its receipt wait settles
        expect(wait).toBeTypeOf("function");
    });

    it("should successfully send a transaction on second attempt when first nonce fails", async () => {
        (mockSigner.getTransactionCount as Mock)
            .mockRejectedValueOnce(new Error("First attempt failed"))
            .mockResolvedValueOnce(6);
        const { hash: txHash, wait } = await sendTx(mockSigner, mockTx, 10);

        expect(mockSigner.getTransactionCount).toHaveBeenCalledTimes(2);
        expect(mockSigner.getTransactionCount).toHaveBeenCalledWith({
            address: "0xsender",
            blockTag: "latest",
        });
        expect(mockSigner.sendRawTransaction).toHaveBeenCalledTimes(1);
        expect(mockSigner.account.signTransaction).toHaveBeenCalledWith(
            { ...mockTx, nonce: 6, chainId: 1 },
            { serializer: undefined },
        );
        expect(txHash).toBe("0xhash");
        expect(mockSigner.busy).toBe(true); // in flight until its receipt wait settles
        expect(wait).toBeTypeOf("function");
    });

    it("should send right away without waiting on a busy signer", async () => {
        // the caller hands the signer over locked
        mockSigner.busy = true;

        await sendTx(mockSigner, mockTx);

        expect(mockSigner.sendRawTransaction).toHaveBeenCalledTimes(1);
        // the lock stays for the receipt wait to release
        expect(mockSigner.busy).toBe(true);
    });

    it("should lock the signer once the tx is in flight, not before", async () => {
        const states: boolean[] = [];
        mockSigner.sendRawTransaction = vi.fn().mockImplementation(async () => {
            states.push(mockSigner.busy);
            return "0xhash";
        });

        expect(mockSigner.busy).toBe(false);
        await sendTx(mockSigner, mockTx);
        expect(states).toEqual([false]);
        expect(mockSigner.busy).toBe(true);
    });

    it("should free the signer when both attempts fail", async () => {
        const error = new Error("Transaction failed");
        mockSigner.sendRawTransaction = vi.fn().mockRejectedValue(error);

        mockSigner.busy = true;
        await expect(sendTx(mockSigner, mockTx, 10)).rejects.toThrow(error);
        expect(mockSigner.sendRawTransaction).toHaveBeenCalledTimes(2);
        expect(mockSigner.busy).toBe(false);
    });

    it("should keep the signer locked when the first attempt fails and the retry succeeds", async () => {
        (mockSigner.sendRawTransaction as Mock)
            .mockRejectedValueOnce(new Error("First attempt failed"))
            .mockResolvedValueOnce("0xhash");

        mockSigner.busy = true;
        await sendTx(mockSigner, mockTx, 10);
        expect(mockSigner.busy).toBe(true);
    });

    it("should handle getTransactionCount failure", async () => {
        const error = new Error("Failed to get nonce");
        mockSigner.getTransactionCount = vi.fn().mockRejectedValue(error);

        await expect(sendTx(mockSigner, mockTx, 10)).rejects.toThrow(error);
        expect(mockSigner.busy).toBe(false);
        expect(mockSigner.account.signTransaction).not.toHaveBeenCalled();
        expect(mockSigner.sendRawTransaction).not.toHaveBeenCalled();
    });

    it("should use provided gas", async () => {
        const txWithGas = {
            ...mockTx,
            gas: 200000n,
        };

        await sendTx(mockSigner, txWithGas);

        expect(mockSigner.account.signTransaction).toHaveBeenCalledWith(
            expect.objectContaining({
                gas: 200000n,
            }),
            expect.anything(),
        );
    });

    describe("nonce cache", () => {
        it("should cache the next nonce and send the next tx without reading it over rpc", async () => {
            (mockSigner.account as any).address = "0xSender";

            await sendTx(mockSigner, { ...mockTx });
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(6);

            mockSigner.busy = false;
            await sendTx(mockSigner, { ...mockTx });

            // read over rpc only for the first tx
            expect(mockSigner.getTransactionCount).toHaveBeenCalledTimes(1);
            expect((mockSigner.account.signTransaction as Mock).mock.calls[0][0].nonce).toBe(5);
            expect((mockSigner.account.signTransaction as Mock).mock.calls[1][0].nonce).toBe(6);
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(7);
        });

        it("should cache the next nonce for a tx sent through viem sendTransaction", async () => {
            (mockSigner.sendTransaction as Mock).mockResolvedValue("0xviemhash");
            mockSigner.state.nonceCache.set("0xsender", 9);

            await sendTx(mockSigner, { to: mockTx.to, value: 1n } as any);

            expect(mockSigner.getTransactionCount).not.toHaveBeenCalled();
            expect(mockSigner.sendTransaction).toHaveBeenCalledWith(
                expect.objectContaining({ nonce: 9 }),
            );
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(10);
        });

        it("should drop a stale cached nonce on a nonce error and retry with the rpc nonce", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            (mockSigner.sendRawTransaction as Mock)
                .mockRejectedValueOnce(new Error("nonce too low"))
                .mockResolvedValueOnce("0xhash");

            const { hash } = await sendTx(mockSigner, mockTx, 10);

            expect(hash).toBe("0xhash");
            expect(mockSigner.getTransactionCount).toHaveBeenCalledTimes(1);
            expect((mockSigner.account.signTransaction as Mock).mock.calls[0][0].nonce).toBe(3);
            expect((mockSigner.account.signTransaction as Mock).mock.calls[1][0].nonce).toBe(5);
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(6);
        });

        it("should retry with the same cached nonce when the send fails for another reason", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            (mockSigner.sendRawTransaction as Mock)
                .mockRejectedValueOnce(new Error("network error"))
                .mockResolvedValueOnce("0xhash");

            await sendTx(mockSigner, mockTx, 10);

            expect(mockSigner.getTransactionCount).not.toHaveBeenCalled();
            expect((mockSigner.account.signTransaction as Mock).mock.calls[0][0].nonce).toBe(3);
            expect((mockSigner.account.signTransaction as Mock).mock.calls[1][0].nonce).toBe(3);
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(4);
        });

        it("should keep the cached nonce when both attempts fail for another reason", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            mockSigner.sendRawTransaction = vi.fn().mockRejectedValue(new Error("failed"));

            await expect(sendTx(mockSigner, mockTx, 10)).rejects.toThrow("failed");

            expect(mockSigner.getTransactionCount).not.toHaveBeenCalled();
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(3);
            expect(mockSigner.busy).toBe(false);
        });

        it("should leave no cached nonce when the retry fails with a nonce error", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            mockSigner.sendRawTransaction = vi
                .fn()
                .mockRejectedValueOnce(new Error("failed"))
                .mockRejectedValueOnce(new Error("nonce too high"));

            await expect(sendTx(mockSigner, mockTx, 10)).rejects.toThrow("failed");

            expect(mockSigner.state.nonceCache.get("0xsender")).toBeUndefined();
            expect(mockSigner.busy).toBe(false);
        });

        it("should give two concurrent sends of one wallet two different nonces", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            // the sends yield on the rpc, the second starts while the first is out
            mockSigner.sendRawTransaction = vi
                .fn()
                .mockImplementation(
                    () => new Promise((resolve) => setTimeout(() => resolve("0xhash"), 20)),
                );

            await Promise.all([
                sendTx(mockSigner, { ...mockTx }),
                sendTx(mockSigner, { ...mockTx }),
            ]);

            const nonces = (mockSigner.account.signTransaction as Mock).mock.calls.map(
                (call: any[]) => call[0].nonce,
            );
            expect(nonces).toEqual([3, 4]);
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(5);
        });

        it("should give two concurrent sends of one wallet two different nonces when the cache is empty", async () => {
            await Promise.all([
                sendTx(mockSigner, { ...mockTx }),
                sendTx(mockSigner, { ...mockTx }),
            ]);

            // one rpc call for both sends
            expect(mockSigner.getTransactionCount).toHaveBeenCalledTimes(1);
            const nonces = (mockSigner.account.signTransaction as Mock).mock.calls.map(
                (call: any[]) => call[0].nonce,
            );
            expect(nonces).toEqual([5, 6]);
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(7);
        });

        it("should retry with its reserved nonce when a concurrent send reserved the next one", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            mockSigner.sendRawTransaction = vi
                .fn()
                .mockImplementationOnce(
                    () =>
                        new Promise((_, reject) =>
                            setTimeout(() => reject(new Error("network error")), 20),
                        ),
                )
                .mockImplementation(
                    () => new Promise((resolve) => setTimeout(() => resolve("0xhash"), 20)),
                );

            await Promise.all([
                sendTx(mockSigner, { ...mockTx }, 10),
                sendTx(mockSigner, { ...mockTx }, 10),
            ]);

            // 3 failed while 4 was out, the retry sends 3 again, so no gap is left before 4
            const nonces = (mockSigner.account.signTransaction as Mock).mock.calls.map(
                (call: any[]) => call[0].nonce,
            );
            expect(nonces).toEqual([3, 4, 3]);
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(5);
        });

        it("should keep a sent tx in flight until its receipt wait settles", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            (mockSigner.sendRawTransaction as Mock).mockResolvedValueOnce("0xhash");
            // the settle of another tx of the wallet freed it while this one was out
            mockSigner.busy = false;

            const { hash } = await sendTx(mockSigner, { ...mockTx });

            expect(hash).toBe("0xhash");
            expect(mockSigner.busy).toBe(true);
            expect(mockSigner.state.nonceCache.inflightCount("0xsender")).toBe(1);
            expect(mockSigner.state.nonceCache.settle("0xsender", "0xhash")).toBe(0);
        });

        it("should keep the wallet locked when the send fails for good while another tx of it is in flight", async () => {
            mockSigner.state.nonceCache.set("0xsender", 3);
            mockSigner.state.nonceCache.track("0xsender", "0xother");
            mockSigner.busy = true;
            mockSigner.sendRawTransaction = vi.fn().mockRejectedValue(new Error("failed"));

            await expect(sendTx(mockSigner, mockTx, 10)).rejects.toThrow("failed");

            expect(mockSigner.busy).toBe(true);
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(3);
        });
    });
});

describe("Test resetNonce", () => {
    let mockSigner: RainSolverSigner;

    beforeEach(() => {
        mockSigner = {
            account: { address: "0xSender" },
            state: { nonceCache: new NonceCache() },
        } as unknown as RainSolverSigner;
    });

    it("should drop only the signer's cached nonce", () => {
        mockSigner.state.nonceCache.set("0xsender", 8);
        mockSigner.state.nonceCache.set("0xother", 2);
        resetNonce(mockSigner);
        expect(mockSigner.state.nonceCache.get("0xsender")).toBeUndefined();
        expect(mockSigner.state.nonceCache.get("0xother")).toBe(2);
    });

    it("should do nothing when the signer has no cached nonce", () => {
        mockSigner.state.nonceCache.set("0xother", 2);
        resetNonce(mockSigner);
        expect(mockSigner.state.nonceCache.get("0xsender")).toBeUndefined();
        expect(mockSigner.state.nonceCache.get("0xother")).toBe(2);
    });
});

describe("Test isNonceError", () => {
    it("should match the nonce error messages in any of the error fields", () => {
        expect(isNonceError(new Error("nonce too low"))).toBe(true);
        expect(isNonceError(new Error("Nonce Too High"))).toBe(true);
        expect(isNonceError({ details: "invalid nonce" })).toBe(true);
        expect(isNonceError({ shortMessage: "nonce too low: next nonce 5, tx nonce 3" })).toBe(
            true,
        );
        expect(isNonceError({ message: "INVALID NONCE" })).toBe(true);
        expect(isNonceError("nonce too high")).toBe(true);
    });

    it("should prefer details over short message over message", () => {
        expect(
            isNonceError({
                details: "nonce too low",
                shortMessage: "something else",
                message: "something else",
            }),
        ).toBe(true);
        expect(isNonceError({ details: "insufficient funds", message: "nonce too low" })).toBe(
            false,
        );
    });

    it("should not match other errors", () => {
        expect(isNonceError(new Error("already known"))).toBe(false);
        expect(isNonceError(new Error("insufficient funds for gas"))).toBe(false);
        expect(isNonceError(new Error("execution reverted"))).toBe(false);
        expect(isNonceError({ details: "replacement transaction underpriced" })).toBe(false);
        expect(isNonceError(undefined)).toBe(false);
        expect(isNonceError(null)).toBe(false);
        expect(isNonceError(42)).toBe(false);
    });
});

describe("Test isAlreadyKnownTxError", () => {
    it("should match the already known error messages in any of the error fields", () => {
        expect(isAlreadyKnownTxError(new Error("already known"))).toBe(true);
        expect(isAlreadyKnownTxError(new Error("Transaction ALREADY KNOWN"))).toBe(true);
        expect(isAlreadyKnownTxError({ details: "nonce too low" })).toBe(true);
        expect(isAlreadyKnownTxError({ shortMessage: "known transaction: 0xabc" })).toBe(true);
        expect(isAlreadyKnownTxError({ message: "transaction already imported" })).toBe(true);
        expect(isAlreadyKnownTxError({ details: "ALREADY_EXISTS: already exists" })).toBe(true);
        expect(isAlreadyKnownTxError("AlreadyKnown")).toBe(true);
    });

    it("should prefer details over short message over message", () => {
        // details wins even when the other fields dont match
        expect(
            isAlreadyKnownTxError({
                details: "already known",
                shortMessage: "something else",
                message: "something else",
            }),
        ).toBe(true);
        // and a non matching details hides a matching message
        expect(
            isAlreadyKnownTxError({ details: "insufficient funds", message: "already known" }),
        ).toBe(false);
    });

    it("should not match other errors", () => {
        expect(isAlreadyKnownTxError(new Error("insufficient funds for gas"))).toBe(false);
        expect(isAlreadyKnownTxError(new Error("execution reverted"))).toBe(false);
        expect(isAlreadyKnownTxError({ details: "replacement transaction underpriced" })).toBe(
            false,
        );
        expect(isAlreadyKnownTxError(undefined)).toBe(false);
        expect(isAlreadyKnownTxError(null)).toBe(false);
        expect(isAlreadyKnownTxError(42)).toBe(false);
    });
});

describe("Test hasExplicitGasParams", () => {
    it("should be true only with gas limit and a gas price field", () => {
        expect(hasExplicitGasParams({ to: "0x", gas: 1n, gasPrice: 1n } as any)).toBe(true);
        expect(hasExplicitGasParams({ to: "0x", gas: 1n, maxFeePerGas: 1n } as any)).toBe(true);
        expect(hasExplicitGasParams({ to: "0x", gas: 1n } as any)).toBe(false);
        expect(hasExplicitGasParams({ to: "0x", gasPrice: 1n } as any)).toBe(false);
        expect(hasExplicitGasParams({ to: "0x", maxFeePerGas: 1n } as any)).toBe(false);
        expect(hasExplicitGasParams({ to: "0x", value: 1n } as any)).toBe(false);
    });
});

describe("Test broadcastTx", () => {
    const serialized = "0x02abcd" as `0x${string}`;
    const localHash = keccak256(serialized);
    const tx = {
        to: "0xdestination" as `0x${string}`,
        data: "0xdata" as `0x${string}`,
        gas: 100000n,
        gasPrice: 10n,
        nonce: 5,
    };
    let signer: any;
    let request1: Mock;
    let request2: Mock;
    let request3: Mock;
    let transport1: Mock;
    let transport2: Mock;
    let transport3: Mock;
    const serializer = vi.fn();

    // a request that settles only when told to
    const deferred = () => {
        let resolve!: (value: any) => void;
        let reject!: (error: any) => void;
        const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    beforeEach(() => {
        request1 = vi.fn();
        request2 = vi.fn();
        request3 = vi.fn();
        transport1 = vi.fn().mockReturnValue({ request: request1 });
        transport2 = vi.fn().mockReturnValue({ request: request2 });
        transport3 = vi.fn().mockReturnValue({ request: request3 });
        signer = {
            chain: { id: 8453, serializers: { transaction: serializer } },
            account: {
                address: "0xsender",
                signTransaction: vi.fn().mockResolvedValue(serialized),
            },
            state: {
                chainConfig: { id: 8453 },
                appOptions: { multiBroadcast: true },
                rainSolverTransportConfig: { timeout: 1234 },
                client: { getTransaction: vi.fn().mockRejectedValue(new Error("not found")) },
            },
            transport: {
                rpcState: {
                    watchSocket: vi.fn(),
                    urls: ["https://rpc1", "https://rpc2", "https://rpc3"],
                    transports: {
                        "https://rpc1": transport1,
                        "https://rpc2": transport2,
                        "https://rpc3": transport3,
                    },
                },
            },
            getChainId: vi.fn().mockResolvedValue(10),
            sendRawTransaction: vi.fn().mockResolvedValue("0xsinglehash"),
        };
    });

    describe("signing", () => {
        it("should sign the tx as given with the state chain id and the signer chain serializer", async () => {
            request1.mockResolvedValue("0xhash");
            request2.mockResolvedValue("0xhash");
            request3.mockResolvedValue("0xhash");

            await broadcastTx(signer, tx as any);

            expect(signer.account.signTransaction).toHaveBeenCalledTimes(1);
            expect(signer.account.signTransaction).toHaveBeenCalledWith(
                { ...tx, chainId: 8453 },
                { serializer },
            );
            expect(signer.getChainId).not.toHaveBeenCalled();
        });

        it("should read the chain id from the rpc when the state chain config has none", async () => {
            signer.chain = undefined;
            signer.state.chainConfig = {};
            request1.mockResolvedValue("0xhash");
            request2.mockResolvedValue("0xhash");
            request3.mockResolvedValue("0xhash");

            await broadcastTx(signer, tx as any);

            expect(signer.getChainId).toHaveBeenCalledTimes(1);
            expect(signer.account.signTransaction).toHaveBeenCalledWith(
                { ...tx, chainId: 10 },
                { serializer: undefined },
            );
        });

        it("should propagate a signing failure without sending anything", async () => {
            const error = new Error("signing failed");
            signer.account.signTransaction.mockRejectedValue(error);

            await expect(broadcastTx(signer, tx as any)).rejects.toThrow(error);
            expect(request1).not.toHaveBeenCalled();
            expect(request2).not.toHaveBeenCalled();
            expect(request3).not.toHaveBeenCalled();
            expect(signer.sendRawTransaction).not.toHaveBeenCalled();
        });
    });

    describe("single send", () => {
        it("should send the raw tx through the signer transport when multi broadcast is off", async () => {
            signer.state.appOptions.multiBroadcast = false;

            const hash = await broadcastTx(signer, tx as any);

            expect(hash).toBe("0xsinglehash");
            expect(signer.sendRawTransaction).toHaveBeenCalledWith({
                serializedTransaction: serialized,
            });
            expect(transport1).not.toHaveBeenCalled();
            expect(transport2).not.toHaveBeenCalled();
            expect(transport3).not.toHaveBeenCalled();
        });

        it("should send the raw tx through the signer transport with a single rpc pool", async () => {
            signer.transport.rpcState.urls = ["https://rpc1"];

            const hash = await broadcastTx(signer, tx as any);

            expect(hash).toBe("0xsinglehash");
            expect(signer.sendRawTransaction).toHaveBeenCalledTimes(1);
            expect(transport1).not.toHaveBeenCalled();
        });

        it("should send the raw tx through the signer transport without a reachable pool", async () => {
            signer.transport = undefined;

            const hash = await broadcastTx(signer, tx as any);

            expect(hash).toBe("0xsinglehash");
            expect(signer.sendRawTransaction).toHaveBeenCalledTimes(1);
        });

        it("should propagate the send failure", async () => {
            signer.state.appOptions.multiBroadcast = false;
            const error = new Error("send failed");
            signer.sendRawTransaction.mockRejectedValue(error);

            await expect(broadcastTx(signer, tx as any)).rejects.toThrow(error);
        });

        it("should count the send when the node already holds the tx, but not on a nonce error", async () => {
            signer.state.appOptions.multiBroadcast = false;
            signer.sendRawTransaction.mockRejectedValueOnce(new Error("already known"));

            // a retry of a send whose answer got lost, the tx is in the pool
            expect(await broadcastTx(signer, tx as any)).toBe(keccak256(serialized));

            signer.sendRawTransaction.mockRejectedValueOnce(new Error("nonce too high"));
            await expect(broadcastTx(signer, tx as any)).rejects.toThrow("nonce too high");
            expect(signer.state.client.getTransaction).not.toHaveBeenCalled();
        });

        it("should count the send on nonce too low when the tx mined already, else throw", async () => {
            signer.state.appOptions.multiBroadcast = false;
            const hash = keccak256(serialized);

            // the answer got lost, the transport tried the next rpc and the tx mined meanwhile
            signer.sendRawTransaction.mockRejectedValueOnce(new Error("nonce too low"));
            signer.state.client.getTransaction.mockResolvedValueOnce({ hash });
            expect(await broadcastTx(signer, tx as any)).toBe(hash);
            expect(signer.state.client.getTransaction).toHaveBeenCalledWith({ hash });

            // another tx took the nonce, the stale nonce is the caller's to handle
            signer.sendRawTransaction.mockRejectedValueOnce(new Error("nonce too low"));
            await expect(broadcastTx(signer, tx as any)).rejects.toThrow("nonce too low");
        });
    });

    describe("multi send", () => {
        it("should instantiate each pool transport with the signer chain, no retry and the configured timeout", async () => {
            request1.mockResolvedValue("0xhash");
            request2.mockResolvedValue("0xhash");
            request3.mockResolvedValue("0xhash");

            await broadcastTx(signer, tx as any);

            for (const transport of [transport1, transport2, transport3]) {
                expect(transport).toHaveBeenCalledTimes(1);
                expect(transport).toHaveBeenCalledWith({
                    chain: signer.chain,
                    retryCount: 0,
                    timeout: 1234,
                });
            }
            for (const request of [request1, request2, request3]) {
                expect(request).toHaveBeenCalledTimes(1);
                expect(request).toHaveBeenCalledWith({
                    method: "eth_sendRawTransaction",
                    params: [serialized],
                });
            }
        });

        it("should leave the timeout undefined without a transport config", async () => {
            signer.state.rainSolverTransportConfig = undefined;
            request1.mockResolvedValue("0xhash");
            request2.mockResolvedValue("0xhash");
            request3.mockResolvedValue("0xhash");

            await broadcastTx(signer, tx as any);

            expect(transport1).toHaveBeenCalledWith({
                chain: signer.chain,
                retryCount: 0,
                timeout: undefined,
            });
        });

        it("should settle with the first accepted hash while the others are still pending", async () => {
            const slow1 = deferred();
            const slow3 = deferred();
            request1.mockReturnValue(slow1.promise);
            request2.mockResolvedValue("0xhash2");
            request3.mockReturnValue(slow3.promise);

            const hash = await broadcastTx(signer, tx as any);

            // settled before the slow ones answered at all
            expect(hash).toBe("0xhash2");
            expect(request1).toHaveBeenCalledTimes(1);
            expect(request3).toHaveBeenCalledTimes(1);

            // the late answers, success or failure, are inert
            slow1.resolve("0xhash1");
            slow3.reject(new Error("late failure"));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        it("should wait for a later acceptance when the first answers are rejections", async () => {
            const slow = deferred();
            request1.mockRejectedValue(new Error("insufficient funds"));
            request2.mockReturnValue(slow.promise);
            request3.mockRejectedValue(new Error("gas too low"));

            const promise = broadcastTx(signer, tx as any);
            // let the rejections land first
            await new Promise((resolve) => setTimeout(resolve, 0));
            slow.resolve("0xlatehash");

            expect(await promise).toBe("0xlatehash");
        });

        it("should count an already known rejection as acceptance with the local hash", async () => {
            const slow = deferred();
            request1.mockRejectedValue(new Error("already known"));
            request2.mockReturnValue(slow.promise);
            request3.mockReturnValue(slow.promise);

            const hash = await broadcastTx(signer, tx as any);

            expect(hash).toBe(localHash);
            slow.resolve("0xhash");
        });

        it("should return the accepted rpc hash over the local hash when both come in", async () => {
            request1.mockResolvedValue("0xrpchash");
            request2.mockRejectedValue(new Error("already known"));
            request3.mockRejectedValue(new Error("already known"));

            const hash = await broadcastTx(signer, tx as any);

            // whichever settled first wins, both name the same tx
            expect(["0xrpchash", localHash]).toContain(hash);
        });

        it("should count a mix of a real rejection and an already known one as accepted", async () => {
            request1.mockRejectedValue(new Error("insufficient funds"));
            request2.mockRejectedValue({ details: "nonce too low" });
            request3.mockRejectedValue(new Error("execution reverted"));

            const hash = await broadcastTx(signer, tx as any);

            expect(hash).toBe(localHash);
        });

        it("should throw the first rpc error when every rpc rejects", async () => {
            const error1 = new Error("insufficient funds");
            request1.mockRejectedValue(error1);
            request2.mockRejectedValue(new Error("gas too low"));
            request3.mockRejectedValue(new Error("execution reverted"));

            await expect(broadcastTx(signer, tx as any)).rejects.toThrow(error1);
            expect(request1).toHaveBeenCalledTimes(1);
            expect(request2).toHaveBeenCalledTimes(1);
            expect(request3).toHaveBeenCalledTimes(1);
        });

        it("should throw the first rpc error in pool order, not in settle order", async () => {
            const slow = deferred();
            const error1 = new Error("first in pool");
            request1.mockReturnValue(slow.promise);
            request2.mockRejectedValue(new Error("second in pool"));
            request3.mockRejectedValue(new Error("third in pool"));

            const promise = broadcastTx(signer, tx as any);
            await new Promise((resolve) => setTimeout(resolve, 0));
            slow.reject(error1);

            await expect(promise).rejects.toThrow(error1);
        });

        it("should throw non error rejections as they are", async () => {
            request1.mockRejectedValue("rpc unavailable");
            request2.mockRejectedValue("rpc unavailable");
            request3.mockRejectedValue("rpc unavailable");

            await expect(broadcastTx(signer, tx as any)).rejects.toBe("rpc unavailable");
        });

        it("should treat a transport instantiation failure as that rpc rejecting", async () => {
            transport1.mockImplementation(() => {
                throw new Error("bad transport");
            });
            request2.mockResolvedValue("0xhash");
            request3.mockResolvedValue("0xhash");

            const hash = await broadcastTx(signer, tx as any);

            expect(hash).toBe("0xhash");
        });
    });
});

describe("Test estimateGasCost", () => {
    let mockSigner: RainSolverSigner;
    const mockTx = {
        to: "0xdestination" as `0x${string}`,
        data: "0xdata" as `0x${string}`,
    };

    beforeEach(() => {
        mockSigner = {
            state: {
                gasPrice: 20000000000n, // 20 gwei
                chainConfig: {
                    isSpecialL2: false,
                },
                l1GasPrice: undefined,
            },
            estimateGas: vi.fn().mockResolvedValue(100000n),
            extend: vi.fn(),
        } as unknown as RainSolverSigner;
    });

    it("should estimate gas with the configured callBlockTag", async () => {
        for (const tag of ["latest", "earliest", "pending", "safe", "finalized"]) {
            (mockSigner.state as any).appOptions = { callBlockTag: tag };

            await estimateGasCost(mockSigner, mockTx);

            expect(mockSigner.estimateGas).toHaveBeenLastCalledWith({ ...mockTx, blockTag: tag });
        }
    });

    it("should calculate basic gas cost non-L2 chains", async () => {
        const result = await estimateGasCost(mockSigner, mockTx);

        // no block tag by default, callBlockTag is not set
        expect(mockSigner.estimateGas).toHaveBeenCalledWith({ ...mockTx });
        expect(result).toEqual({
            gas: 100000n,
            gasPrice: 20000000000n, // 20 gwei * 110%
            l1GasPrice: 0n,
            l1Cost: 0n,
            totalGasCost: 2000000000000000n, // gas * gasPrice
        });
    });

    it("should include usd value of the total gas cost when gas token usd price is known", async () => {
        (mockSigner.state as any).gasTokenUsdPrice = "2";

        const result = await estimateGasCost(mockSigner, mockTx);

        // price is 2 dollars per gas token, so usd value is 2x the eth value
        expect(result.totalGasCost).toBe(2000000000000000n);
        expect(result.totalGasCostUsd).toBe(4000000000000000n);
    });

    it("should not include usd value of the total gas cost when gas token usd price is unknown", async () => {
        const result = await estimateGasCost(mockSigner, mockTx);

        expect(result.totalGasCostUsd).toBeUndefined();
    });

    it("should calculate gas cost including L2 fees chain is special L2", async () => {
        const mockL2Client = {
            getL1BaseFee: vi.fn().mockResolvedValue(50000000000n), // 50 gwei
            estimateL1Fee: vi.fn().mockResolvedValue(500000000000n), // 500 gwei
        };
        mockSigner.state.chainConfig.isSpecialL2 = true;
        (mockSigner.extend as Mock).mockReturnValue(mockL2Client);

        const result = await estimateGasCost(mockSigner, mockTx);

        expect(mockSigner.extend).toHaveBeenCalledWith(publicActionsL2());
        expect(mockL2Client.getL1BaseFee).toHaveBeenCalled();
        expect(mockL2Client.estimateL1Fee).toHaveBeenCalledWith({
            to: mockTx.to,
            data: mockTx.data,
        });
        expect(result).toEqual({
            gas: 100000n,
            gasPrice: 20000000000n,
            l1GasPrice: 50000000000n,
            l1Cost: 500000000000n,
            totalGasCost: 20000000000n * 100000n + 500000000000n, // L2 gas cost + L1 cost
        });
    });

    it("should use state L1 gas price", async () => {
        const mockL2Client = {
            getL1BaseFee: vi.fn(),
            estimateL1Fee: vi.fn().mockResolvedValue(500000000000n),
        };
        mockSigner.state.chainConfig.isSpecialL2 = true;
        mockSigner.state.l1GasPrice = 40000000000n; // 40 gwei
        (mockSigner.extend as Mock).mockReturnValue(mockL2Client);

        const result = await estimateGasCost(mockSigner, mockTx);

        expect(mockL2Client.getL1BaseFee).not.toHaveBeenCalled();
        expect(result.l1GasPrice).toBe(0n);
    });

    it("should handle L2 estimation errors gracefully", async () => {
        const mockL2Client = {
            getL1BaseFee: vi.fn().mockRejectedValue(new Error("L1 fee estimation failed")),
            estimateL1Fee: vi.fn().mockRejectedValue(new Error("L2 fee estimation failed")),
        };
        mockSigner.state.chainConfig.isSpecialL2 = true;
        (mockSigner.extend as Mock).mockReturnValue(mockL2Client);

        const result = await estimateGasCost(mockSigner, mockTx);

        expect(result).toEqual({
            gas: 100000n,
            gasPrice: 20000000000n,
            l1GasPrice: 0n,
            l1Cost: 0n,
            totalGasCost: 2000000000000000n, // Only L2 gas cost
        });
    });
});

describe("Test getTxGas", () => {
    const originalGas = 100000n;

    it("should return original gas when no transactionGas is set", () => {
        const state = {
            transactionGas: undefined,
        } as SharedState;
        const result = getTxGas(state, originalGas);

        expect(result).toBe(originalGas);
    });

    it("should apply percentage multiplier when transactionGas ends with %", () => {
        const state = {
            transactionGas: "150%", // 150% of original gas
        } as SharedState;
        const result = getTxGas(state, originalGas);

        expect(result).toBe(150000n); // 100000 * 150 / 100
    });

    it("should use fixed gas value when transactionGas is a number string", () => {
        const state = {
            transactionGas: "200000",
        } as SharedState;
        const result = getTxGas(state, originalGas);

        expect(result).toBe(200000n);
    });
});

describe("Test getSelfBalance", () => {
    it("should return the balance for the signer's address", async () => {
        const mockSigner = {
            account: {
                address: "0xuser",
            },
            getBalance: vi.fn(),
        } as unknown as RainSolverSigner;
        const expectedBalance = 1000000n;
        (mockSigner.getBalance as any).mockResolvedValue(expectedBalance);
        const balance = await getSelfBalance(mockSigner);

        expect(mockSigner.getBalance).toHaveBeenCalledWith({
            address: "0xuser",
        });
        expect(balance).toBe(expectedBalance);
    });
});

describe("Test getWriteSignerFrom", () => {
    const account = privateKeyToAccount(
        "0x1234567890123456789012345678901234567890123456789012345678901234",
    );

    it("should return same signer when no write RPC is configured", () => {
        const mockState = new SharedState({
            rpcState: new RpcState([{ url: "https://example.com" }]),
            chainConfig: {
                id: 1,
                isSpecialL2: false,
            },
        } as any);

        const signer = RainSolverSigner.create(account, mockState);
        const spySigner = vi.spyOn(RainSolverSigner, "create");
        getWriteSignerFrom(signer);

        expect(spySigner).toHaveBeenCalledTimes(0);

        spySigner.mockRestore();
    });

    it("should return new signer with write RPC when configured", () => {
        const mockState = new SharedState({
            rpcState: new RpcState([{ url: "https://example.com" }]),
            writeRpcState: new RpcState([{ url: "https://example-write.com" }]),
            chainConfig: {
                id: 1,
                isSpecialL2: false,
            },
        } as any);

        const signer: any = RainSolverSigner.create(account, mockState);
        const spySigner = vi.spyOn(RainSolverSigner, "create");
        getWriteSignerFrom(signer);

        expect(spySigner).toHaveBeenCalledTimes(1);
        expect(spySigner).toHaveBeenCalledWith(account, mockState, true);

        spySigner.mockRestore();
    });

    describe("shared busy state", () => {
        let mockState: SharedState;
        let signer: RainSolverSigner;

        beforeEach(() => {
            mockState = new SharedState({
                rpcState: new RpcState([{ url: "https://example.com" }]),
                writeRpcState: new RpcState([{ url: "https://example-write.com" }]),
                chainConfig: {
                    id: 1,
                    isSpecialL2: false,
                },
            } as any);
            signer = RainSolverSigner.create(account, mockState);
        });

        it("should share the busy state of the signer with each of its write signers", () => {
            const writeSigner1 = getWriteSignerFrom(signer);
            const writeSigner2 = getWriteSignerFrom(signer);
            expect(writeSigner1).not.toBe(signer);

            // the lock the caller takes on the wallet shows on every write signer
            signer.busy = true;
            expect(writeSigner1.busy).toBe(true);
            expect(writeSigner2.busy).toBe(true);

            // a write signer that frees the wallet frees it for all of them
            writeSigner1.busy = false;
            expect(signer.busy).toBe(false);
            expect(writeSigner2.busy).toBe(false);
        });

        it("should keep the wallet locked after a successful send through a write signer", async () => {
            mockState.nonceCache.set(account.address, 5);
            const sendTransaction = vi.fn().mockResolvedValue("0xhash");
            const writeSigner = getWriteSignerFrom(signer);
            (writeSigner as any).sendTransaction = sendTransaction;

            signer.busy = true;
            const { hash } = await sendTx(writeSigner, { to: account.address, value: 1n } as any);

            expect(hash).toBe("0xhash");
            expect(sendTransaction.mock.calls[0][0].nonce).toBe(5);
            expect(signer.busy).toBe(true);
        });

        it("should free the wallet when a send through a write signer fails on both attempts", async () => {
            mockState.nonceCache.set(account.address, 5);
            const sendTransaction = vi.fn().mockRejectedValue(new Error("failed"));
            const writeSigner = getWriteSignerFrom(signer);
            (writeSigner as any).sendTransaction = sendTransaction;

            signer.busy = true;
            await expect(
                sendTx(writeSigner, { to: account.address, value: 1n } as any, 10),
            ).rejects.toThrow("failed");

            expect(sendTransaction).toHaveBeenCalledTimes(2);
            expect(signer.busy).toBe(false);
            // both attempts sent the same nonce and gave it back
            expect(sendTransaction.mock.calls[0][0].nonce).toBe(5);
            expect(sendTransaction.mock.calls[1][0].nonce).toBe(5);
            expect(mockState.nonceCache.get(account.address)).toBe(5);
        });
    });
});

describe("Test tryGetReceipt", () => {
    let mockSigner: RainSolverSigner;
    let sleepSpy: any;
    let promiseTimeoutSpy: any;

    beforeEach(() => {
        mockSigner = {
            busy: true,
            account: { address: "0xSender" },
            // the mined tx count the refresh after a timeout reads
            getTransactionCount: vi.fn().mockResolvedValue(9),
            state: {
                appOptions: { blockTime: 150 },
                blockNumber: 100n,
                client: {
                    getTransactionReceipt: vi.fn(),
                },
                nonceCache: new NonceCache(),
            },
        } as unknown as RainSolverSigner;
        mockSigner.state.nonceCache.set("0xsender", 7);

        sleepSpy = vi.spyOn(common, "sleep");
        promiseTimeoutSpy = vi.spyOn(common, "promiseTimeout");
        vi.clearAllMocks();
    });

    /** Advances the mock state's block number every "every" ms until cleared */
    function startBlocks(every: number) {
        const timer = setInterval(() => ((mockSigner.state as any).blockNumber += 1n), every);
        return () => clearInterval(timer);
    }

    it("should look up the receipt once per new block", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock)
            .mockRejectedValueOnce(new Error("not found"))
            .mockResolvedValueOnce({ status: "success" });
        // the watcher advances the block number twice, a tick apart
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 50);
        setTimeout(() => ((mockSigner.state as any).blockNumber = 102n), 500);

        const start = Date.now();
        const result = await tryGetReceipt(mockSigner, "0xhash", 5_000, 2_000);

        expect(result).toEqual({ status: "success" });
        expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalledTimes(2);
        // two lookups right after the two new blocks
        expect(Date.now() - start).toBeLessThan(1_200);
        // the block number is checked at a fifth of the polling interval
        expect(sleepSpy).toHaveBeenCalledWith(400);
    });

    it("should not look up the receipt while the block number stays the same", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock).mockResolvedValue({
            status: "success",
        });

        await expect(tryGetReceipt(mockSigner, "0xhash", 700, 100)).rejects.toBeInstanceOf(
            WaitForTransactionReceiptTimeoutError,
        );
        // a fifth of the polling interval is below the 300ms floor of the tick
        expect(sleepSpy).toHaveBeenCalledWith(300);
        expect(mockSigner.state.client.getTransactionReceipt).not.toHaveBeenCalled();
    });

    it("should default the polling interval to the block time and the timeout to 3 block times, at least 5s", async () => {
        (mockSigner.state.appOptions as any).blockTime = 500;
        (mockSigner.state.client.getTransactionReceipt as Mock).mockResolvedValue({
            status: "success",
        });
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 50);

        const start = Date.now();
        await tryGetReceipt(mockSigner, "0xhash");

        // a fifth of the block time is below the 300ms floor of the tick, and 3
        // block times are below the 5s floor of the timeout
        expect(sleepSpy).toHaveBeenCalledWith(300);
        expect(promiseTimeoutSpy).toHaveBeenCalledWith(
            expect.any(Promise),
            5_000,
            expect.any(Object),
        );
        expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalledTimes(1);
        expect(Date.now() - start).toBeLessThan(600);
    });

    it("should default the timeout to 3 block times when that is above 5s", async () => {
        (mockSigner.state.appOptions as any).blockTime = 2_000;
        (mockSigner.state.client.getTransactionReceipt as Mock).mockResolvedValue({
            status: "success",
        });
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 50);

        await tryGetReceipt(mockSigner, "0xhash");

        // a fifth of the block time and 3 block times are above the floors
        expect(sleepSpy).toHaveBeenCalledWith(400);
        expect(promiseTimeoutSpy).toHaveBeenCalledWith(
            expect.any(Promise),
            6_000,
            expect.any(Object),
        );
        expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalledTimes(1);
    });

    it("should default the timeout to the configured txTimeout when it is set", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock).mockResolvedValue({
            status: "success",
        });

        // above and below the 3 block times and 5s default, the config is used as is
        for (const txTimeout of [20_000, 1_000]) {
            (mockSigner.state.appOptions as any).blockTime = 2_000;
            (mockSigner.state.appOptions as any).txTimeout = txTimeout;
            (mockSigner.state as any).blockNumber = 100n;
            setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 50);
            promiseTimeoutSpy.mockClear();

            await tryGetReceipt(mockSigner, "0xhash");

            expect(promiseTimeoutSpy).toHaveBeenCalledWith(
                expect.any(Promise),
                txTimeout,
                expect.any(Object),
            );
        }

        // an explicit timeout still wins over the config
        (mockSigner.state as any).blockNumber = 100n;
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 50);
        promiseTimeoutSpy.mockClear();
        await tryGetReceipt(mockSigner, "0xhash", 3_000);
        expect(promiseTimeoutSpy).toHaveBeenCalledWith(
            expect.any(Promise),
            3_000,
            expect.any(Object),
        );
    });

    it("should stop polling once the wait has timed out", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock).mockRejectedValue(
            new Error("not found"),
        );
        const stopBlocks = startBlocks(5);

        try {
            await expect(tryGetReceipt(mockSigner, "0xhash", 700, 10)).rejects.toBeInstanceOf(
                WaitForTransactionReceiptTimeoutError,
            );
            expect(mockSigner.busy).toBe(false);
            // the receipt was looked up while the wait was alive
            expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalled();

            // the dead wait must not keep polling the receipt in the background
            // even though the block number keeps advancing, for longer than a tick
            await new Promise((resolve) => setTimeout(resolve, 20));
            const calls = (mockSigner.state.client.getTransactionReceipt as Mock).mock.calls.length;
            await new Promise((resolve) => setTimeout(resolve, 400));
            expect((mockSigner.state.client.getTransactionReceipt as Mock).mock.calls.length).toBe(
                calls,
            );
        } finally {
            stopBlocks();
        }
    });

    it("should correctly try to get transaction receipt", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock)
            .mockImplementationOnce(() => {
                throw new Error("not found");
            }) // 1st call error
            .mockImplementationOnce(() => {
                throw new Error("not found");
            }) // 2nd call error
            .mockImplementationOnce(() => {
                throw new Error("not found");
            }) // 3rd call error
            .mockResolvedValueOnce({ status: "success" }); // 4th call success
        const stopBlocks = startBlocks(40);
        const result = await tryGetReceipt(mockSigner, "0xhash", 2_000, 150).finally(stopBlocks);

        expect(result).toEqual({ status: "success" });
        expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalledTimes(4);
        expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalledWith({
            hash: "0xhash",
        });
        expect(sleepSpy).toHaveBeenCalledWith(300);
        expect(promiseTimeoutSpy).toHaveBeenCalledTimes(1);
        expect(promiseTimeoutSpy).toHaveBeenCalledWith(
            expect.any(Promise),
            2000,
            expect.any(Object),
        );
        expect(mockSigner.busy).toBe(false);
        // a mined tx keeps the cached nonce
        expect(mockSigner.state.nonceCache.get("0xsender")).toBe(7);
        expect(mockSigner.getTransactionCount).not.toHaveBeenCalled();
    });

    it("should refresh the cached nonce from the mined tx count on timeout before freeing the signer", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock).mockRejectedValue(
            new Error("not found"),
        );
        let busyAtRefresh: boolean | undefined;
        (mockSigner.getTransactionCount as Mock).mockImplementation(async () => {
            busyAtRefresh = mockSigner.busy;
            return 9;
        });
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 30);

        await expect(tryGetReceipt(mockSigner, "0xhash", 150, 300)).rejects.toBeInstanceOf(
            WaitForTransactionReceiptTimeoutError,
        );

        expect(busyAtRefresh).toBe(true);
        expect(mockSigner.busy).toBe(false);
        expect(mockSigner.state.nonceCache.get("0xsender")).toBe(9);
        expect(mockSigner.getTransactionCount).toHaveBeenCalledTimes(1);
        expect(mockSigner.getTransactionCount).toHaveBeenCalledWith({
            address: "0xSender",
            blockTag: "latest",
        });
    });

    describe("timeout while another tx of the wallet is in flight", () => {
        beforeEach(() => {
            (mockSigner.state.client.getTransactionReceipt as Mock).mockRejectedValue(
                new Error("not found"),
            );
            setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 30);
        });

        it("should reset the cache and keep the signer locked", async () => {
            mockSigner.state.nonceCache.track("0xsender", "0xhash");
            mockSigner.state.nonceCache.track("0xsender", "0xother");
            (mockSigner.getTransactionCount as Mock).mockResolvedValue(5);

            await expect(tryGetReceipt(mockSigner, "0xhash", 150, 300)).rejects.toBeInstanceOf(
                WaitForTransactionReceiptTimeoutError,
            );

            // the next send takes 5, the other tx times out too or the next sends replace it
            expect(mockSigner.state.nonceCache.get("0xsender")).toBe(5);
            expect(mockSigner.state.nonceCache.inflightCount("0xsender")).toBe(1);
            expect(mockSigner.busy).toBe(true);
        });

        it("should free the signer when the other tx settles while the refresh is in flight", async () => {
            mockSigner.state.nonceCache.track("0xsender", "0xhash");
            mockSigner.state.nonceCache.track("0xsender", "0xother");
            // the wait of the tx at 6 ends while this refresh fetches
            (mockSigner.getTransactionCount as Mock).mockImplementation(async () => {
                mockSigner.state.nonceCache.settle("0xsender", "0xother");
                mockSigner.busy = false;
                return 5;
            });

            await expect(tryGetReceipt(mockSigner, "0xhash", 150, 300)).rejects.toBeInstanceOf(
                WaitForTransactionReceiptTimeoutError,
            );

            // nothing is in flight anymore, a stale lock would hang waitUntilFree
            expect(mockSigner.state.nonceCache.inflightCount("0xsender")).toBe(0);
            expect(mockSigner.busy).toBe(false);
        });
    });

    it("should keep the signer locked when the tx mines while another tx of it is in flight", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock).mockResolvedValue({
            status: "success",
        });
        mockSigner.state.nonceCache.track("0xsender", "0xhash");
        mockSigner.state.nonceCache.track("0xsender", "0xother");
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 30);

        await tryGetReceipt(mockSigner, "0xhash", 1_000, 300);

        expect(mockSigner.state.nonceCache.inflightCount("0xsender")).toBe(1);
        expect(mockSigner.busy).toBe(true);
    });

    it("should drop the cached nonce when the refresh after a timeout fails", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock).mockRejectedValue(
            new Error("not found"),
        );
        (mockSigner.getTransactionCount as Mock).mockRejectedValue(new Error("rpc down"));
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 30);

        await expect(tryGetReceipt(mockSigner, "0xhash", 150, 300)).rejects.toBeInstanceOf(
            WaitForTransactionReceiptTimeoutError,
        );

        expect(mockSigner.busy).toBe(false);
        expect(mockSigner.state.nonceCache.get("0xsender")).toBeUndefined();
    });

    it("should hit timeout", async () => {
        (mockSigner.state.client.getTransactionReceipt as Mock).mockImplementationOnce(() => {
            throw new Error("not found");
        });
        // a single new block before the timeout
        setTimeout(() => ((mockSigner.state as any).blockNumber = 101n), 30);
        await tryGetReceipt(mockSigner, "0xhash", 500, 300).catch((err) => {
            expect(err).toBeInstanceOf(WaitForTransactionReceiptTimeoutError);
        });

        expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalledTimes(1);
        expect(mockSigner.state.client.getTransactionReceipt).toHaveBeenCalledWith({
            hash: "0xhash",
        });
        expect(sleepSpy).toHaveBeenCalledWith(300);
        expect(promiseTimeoutSpy).toHaveBeenCalledTimes(1);
        expect(promiseTimeoutSpy).toHaveBeenCalledWith(
            expect.any(Promise),
            500,
            new WaitForTransactionReceiptTimeoutError({ hash: "0xhash" }),
        );
        expect(mockSigner.busy).toBe(false);
        // the tx did not mine, so the cached nonce is refreshed from the chain
        expect(mockSigner.state.nonceCache.get("0xsender")).toBe(9);
    });
});
