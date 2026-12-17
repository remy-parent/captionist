// Minimal fake of the Anthropic Messages API: always returns the same kind of caption (as the
// structured JSON the real API returns for output_config.format) and
// records every request so tests can assert on the prompt that was actually sent.
// Push a full response body onto `queue` to return it instead of the next default caption.
import http from "node:http";

export function startMockAnthropic() {
  const calls = [];
  const queue = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const json = JSON.parse(body || "{}");
      const blocks = json.messages?.[0]?.content ?? [];
      calls.push({
        model: json.model,
        maxTokens: json.max_tokens,
        format: json.output_config?.format,
        system: String(json.system),
        imageType: blocks.find((b) => b.type === "image")?.source?.media_type,
        image: blocks.find((b) => b.type === "image")?.source?.data,
        text: blocks.find((b) => b.type === "text")?.text ?? "",
      });
      res.writeHead(200, { "content-type": "application/json" });
      const scripted = queue.shift();
      res.end(
        JSON.stringify(scripted ? { id: `msg_${++n}`, type: "message", role: "assistant", model: json.model, ...scripted } : {
          id: `msg_${++n}`,
          type: "message",
          role: "assistant",
          model: json.model,
          content: [{ type: "text", text: JSON.stringify({ caption: `Test caption ${n}.` }) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, calls, queue, url: `http://127.0.0.1:${server.address().port}` }));
  });
}
