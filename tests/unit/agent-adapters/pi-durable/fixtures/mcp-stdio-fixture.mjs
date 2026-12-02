import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  if (request.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1.0.0" },
        instructions: "Use project fixture tools for verification.",
      },
    });
    return;
  }
  if (request.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        tools: [
          {
            name: "ping",
            description: "Return structured pong",
            inputSchema: {
              type: "object",
              properties: { value: { type: "string" } },
            },
            outputSchema: {
              type: "object",
              properties: { pong: { type: "string" } },
              required: ["pong"],
            },
          },
        ],
      },
    });
    return;
  }
  if (request.method === "tools/call") {
    const value = request.params?.arguments?.value ?? "ok";
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        content: [{ type: "text", text: `pong:${value}` }],
        structuredContent: { pong: value },
        _meta: { internal: true },
      },
    });
  }
});
