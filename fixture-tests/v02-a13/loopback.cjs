// The CLI should only contact the installed local emulators. Block remote
// sockets before hostname resolution, including update and download attempts.
const net = require("node:net");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [options, second] = Array.isArray(args[0]) ? args[0] : args;
  const host = options?.host ?? (typeof second === "string" ? second : "localhost");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    this.destroy(Object.assign(new Error("A13 requires loopback"), { code: "ENETUNREACH" }));
    return this;
  }
  return connect.apply(this, args);
};
