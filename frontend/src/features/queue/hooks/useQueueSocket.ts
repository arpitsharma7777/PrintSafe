import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSocket } from "../../../sockets/socketContext";

export const useQueueSocket = (shopId?: string | null) => {
  const { socket } = useSocket();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!socket || !shopId) return;

    const invalidateQueue = () => {
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
    };

    socket.on("connect", invalidateQueue);
    socket.on("job:created", invalidateQueue);
    socket.on("job:printing", invalidateQueue);
    socket.on("job:printed", invalidateQueue);
    socket.on("job:deleted", invalidateQueue);
    socket.on("job:failed", invalidateQueue);

    return () => {
      socket.off("connect", invalidateQueue);
      socket.off("job:created", invalidateQueue);
      socket.off("job:printing", invalidateQueue);
      socket.off("job:printed", invalidateQueue);
      socket.off("job:deleted", invalidateQueue);
      socket.off("job:failed", invalidateQueue);
    };
  }, [socket, shopId, queryClient]);
};
