import React, { useEffect, useMemo, useState } from "react";
import { io } from "socket.io-client";
import { useAuthStore } from "../store/authStore";
import { SocketContext } from "./socketContext";
import type { ConnectionStatus } from "./socketContext";

export const SocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const session = useAuthStore(s => s.session);
  const socket = useMemo(() => {
    const wsUrl = import.meta.env.VITE_WS_URL || window.location.origin;
    return io(wsUrl, {
      autoConnect: false,
      forceNew: true,
      withCredentials: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      randomizationFactor: 0.5,
      auth: session ? { operator: true } : {},
    });
  }, [session]);
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    socket.connected ? "connected" : "disconnected"
  );

  useEffect(() => {
    const handleConnect = () => setStatus("connected");
    const handleDisconnect = () => setStatus("disconnected");
    const handleReconnectAttempt = () => setStatus("reconnecting");
    const handleConnectError = (err: Error) => {
      // Auth failures surface as disconnect; keep UI in offline state.
      console.warn("Socket connection error:", err.message);
      setStatus(socket.active ? "reconnecting" : "disconnected");
    };

    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.on("connect_error", handleConnectError);
    socket.io.on("reconnect_attempt", handleReconnectAttempt);
    socket.io.on("reconnect_error", handleDisconnect);
    socket.io.on("reconnect_failed", handleDisconnect);
    socket.connect();

    return () => {
      socket.disconnect();
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
      socket.off("connect_error", handleConnectError);
      socket.io.off("reconnect_attempt", handleReconnectAttempt);
      socket.io.off("reconnect_error", handleDisconnect);
      socket.io.off("reconnect_failed", handleDisconnect);
    };
  }, [socket]);

  return (
    <SocketContext.Provider value={{ socket, status }}>
      {children}
    </SocketContext.Provider>
  );
};
