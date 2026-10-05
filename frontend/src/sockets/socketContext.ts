import { createContext, useContext } from "react";
import type { Socket } from "socket.io-client";

export type ConnectionStatus = "connected" | "reconnecting" | "disconnected";

export interface SocketContextType {
  socket: Socket | null;
  status: ConnectionStatus;
  joinShop: (shopId: string) => void;
}

export const SocketContext = createContext<SocketContextType>({
  socket: null,
  status: "disconnected",
  joinShop: () => undefined,
});

export const useSocket = () => useContext(SocketContext);
