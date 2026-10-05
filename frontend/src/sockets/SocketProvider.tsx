import React, { useEffect, useState } from "react";
import { io, Socket } from "socket.io-client";
import { SocketContext } from "./socketContext";
import type { ConnectionStatus } from "./socketContext";

export const SocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [socket] = useState<Socket>(() => {
    const wsUrl = import.meta.env.VITE_WS_URL || "http://localhost:5000";
    return io(wsUrl, {
      autoConnect: true,
      withCredentials: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      // Read token on every (re)connect so login/logout is picked up.
      auth: (cb) => {
        cb({ token: localStorage.getItem("printsafe_token") });
      },
    });
  });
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
      setStatus("disconnected");
    };

    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.on("connect_error", handleConnectError);
    socket.io.on("reconnect_attempt", handleReconnectAttempt);
    socket.io.on("reconnect_error", handleDisconnect);
    socket.io.on("reconnect_failed", handleDisconnect);

    return () => {
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
      socket.off("connect_error", handleConnectError);
      socket.io.off("reconnect_attempt", handleReconnectAttempt);
      socket.io.off("reconnect_error", handleDisconnect);
      socket.io.off("reconnect_failed", handleDisconnect);
      socket.disconnect();
    };
  }, [socket]);

  const joinShop = (shopId: string) => {
    if (socket && shopId) {
      // Server validates this against the JWT shop_id; mismatch is rejected.
      socket.emit("join", shopId);
    }
  };

  return (
    <SocketContext.Provider value={{ socket, status, joinShop }}>
      {children}
    </SocketContext.Provider>
  );
};
