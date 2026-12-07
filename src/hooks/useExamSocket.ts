import { useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import type { WsServerEvent } from '../shared/types';

export function useExamSocket(onEvent: (event: WsServerEvent) => void): void {
  const { token } = useAuth();
  const callbackRef = useRef(onEvent);

  useEffect(() => {
    callbackRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!token) return;

    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      // "/api/ws" works both locally and on Vercel (where /api/* is the serverless function).
      const wsUrl = `${protocol}//${window.location.host}/api/ws`;
      socket = new WebSocket(wsUrl);

      socket.onopen = () => {
        attempts = 0;
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'ws:auth', token }));
        }
      };

      socket.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as WsServerEvent;
          callbackRef.current(parsed);
        } catch {
          // ignore malformed messages
        }
      };

      socket.onclose = () => {
        if (disposed) return;
        attempts += 1;
        const delayMs = Math.min(8000, 1000 * Math.pow(1.5, Math.min(attempts, 5)));
        reconnectTimer = window.setTimeout(connect, delayMs);
      };

      socket.onerror = () => {
        socket?.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        socket.close();
      }
    };
  }, [token]);
}
