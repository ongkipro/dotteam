import { useEffect, useRef, useState } from "react";

/** `resyncing`: the connection is back and the room is read again before anything can be sent. */
export type Connection = "online" | "offline" | "resyncing";

/** What to do when the connection goes and comes back; only the read of the latest change ends the wait. */
export function connectionChanges(resync: () => Promise<void>, report: (connection: Connection) => void) {
  let latest = 0;
  return {
    offline() {
      latest += 1;
      report("offline");
    },
    online() {
      const change = (latest += 1);
      report("resyncing");
      // A failed read shows its own notice; the server still decides about a send.
      const done = () => {
        if (change === latest) report("online");
      };
      void resync().then(done, done);
    },
    stop() {
      latest += 1;
    },
  };
}

/** The browser's connection; `resync` runs each time it comes back. */
export function useConnection(resync: () => Promise<void>): Connection {
  const [connection, setConnection] = useState<Connection>(() => (navigator.onLine ? "online" : "offline"));
  const latest = useRef(resync);
  useEffect(() => {
    latest.current = resync;
  });
  useEffect(() => {
    const { offline, online, stop } = connectionChanges(() => latest.current(), setConnection);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      stop();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, []);
  return connection;
}
