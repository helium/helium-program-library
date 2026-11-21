import { createServer, Server } from "http";
import { AddressInfo } from "net";

/** An RPC result value wrapped in the context web3.js expects. */
export const withContext = (value: unknown) => ({
  context: { apiVersion: "2.0.0", slot: 1 },
  value,
});

interface JsonRpcRequest {
  id: unknown;
  method: string;
  params: unknown[];
}

/**
 * A JSON-RPC server on a free local port. `rpcResult` answers each call, single
 * or batched. A method it returns `undefined` for gets a method-not-found error.
 */
export const startStubRpc = (
  rpcResult: (method: string, params: any[]) => unknown
): Promise<{ server: Server; url: string }> =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const answer = ({ id, method, params }: JsonRpcRequest) => {
          const result = rpcResult(method, params ?? []);
          return result === undefined
            ? {
                jsonrpc: "2.0",
                id,
                error: { code: -32601, message: `unstubbed: ${method}` },
              }
            : { jsonrpc: "2.0", id, result };
        };
        const parsed = JSON.parse(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            Array.isArray(parsed) ? parsed.map(answer) : answer(parsed)
          )
        );
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
