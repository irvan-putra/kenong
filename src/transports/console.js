// The development transport: approval messages go to stdout, so the whole queue
// can be driven from one terminal before any chat channel exists.

export function createConsoleTransport({ write = (text) => process.stdout.write(`${text}\n`) } = {}) {
  let sent = 0;
  return {
    name: 'console',
    async send(message) {
      sent += 1;
      const messageId = `console-${sent}`;
      write(`--- ${message.kind} · ${message.post_id} · ${messageId} ---`);
      write(message.text);
      return { messageId };
    },
  };
}
