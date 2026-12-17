import React from "react";
import { render } from "react-dom";
import { ApolloClient } from "@apollo/client";
import { AppSyncRealTimeSubscriptionHandshakeLink } from "aws-appsync-subscription-link/lib/realtime-subscription-handshake-link";
import { gqlOnMutateItem } from "../gql";
import { mount } from "../src/entry";
import { SubscriptionRetryLink } from "../src/subscriptionRetryLink";

jest.mock("preact/debug", () => ({}));
jest.mock("uuid", () => ({ v4: () => "test-subscription-id" }));
jest.mock("react-dom", () => ({ render: jest.fn() }));
jest.mock("../src/app", () => ({ PinBoardApp: () => null }));
jest.mock("@emotion/cache", () => ({ __esModule: true, default: () => ({}) }));
jest.mock("@guardian/user-telemetry-client", () => ({
  UserTelemetryEventSender: jest.fn(),
}));
jest.mock("@sentry/hub", () => ({ getMainCarrier: jest.fn() }));
jest.mock("@sentry/react", () => ({
  Hub: class {
    configureScope() {
      return undefined;
    }
  },
  BrowserClient: class {},
  getHubFromCarrier: () => ({ getClient: () => ({}) }),
  addGlobalEventProcessor: jest.fn(),
}));

async function flushPromises() {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

function createSocket(): WebSocket {
  const socket = Object.create(null);
  Object.defineProperties(socket, {
    send: { value: jest.fn(), writable: true },
    close: { value: jest.fn(), writable: true },
    readyState: { value: WebSocket.OPEN },
  });
  return socket;
}

function receive(socket: WebSocket, message: Record<string, unknown>) {
  socket.onmessage?.call(
    socket,
    Object.assign(Object.create(null), { data: JSON.stringify(message) })
  );
}

async function handshakeAndSendData(socket: WebSocket, id: string) {
  socket.onopen?.call(socket, Object.create(null));
  await flushPromises();
  expect(socket.send).toHaveBeenCalledWith(
    JSON.stringify({ type: "connection_init" })
  );
  receive(socket, {
    type: "connection_ack",
    payload: { connectionTimeoutMs: 1000 },
  });
  await flushPromises();
  const start = (
    socket.send as jest.MockedFunction<typeof socket.send>
  ).mock.calls
    .map(([data]) => JSON.parse(String(data)))
    .find((message) => message.type === "start");
  expect(start).toBeDefined();
  receive(socket, { type: "start_ack", id: start.id });
  receive(socket, {
    type: "data",
    id: start.id,
    payload: { data: { onMutateItem: { id } } },
  });
}

describe("Pinboard AppSync subscription disconnects", () => {
  let sockets: WebSocket[];
  let createWebSocket: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { hostname: "localhost" } },
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { createElement: () => ({}), body: { appendChild: jest.fn() } },
    });

    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      value: { OPEN: 1 },
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: jest.fn(),
    });
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(Math, "random").mockReturnValue(0);
    sockets = [];
    createWebSocket = jest
      .spyOn(AppSyncRealTimeSubscriptionHandshakeLink, "createWebSocket")
      .mockImplementation(() => {
        const socket = createSocket();
        sockets.push(socket);
        return socket;
      });
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "WebSocket");
    Reflect.deleteProperty(globalThis, "fetch");
  });

  it.each(["close", "timeout"])(
    "reports a %s disconnect and automatically resubscribes",
    async (disconnect) => {
      mount({
        userEmail: "test@example.com",
        permissions: [],
        stage: "CODE",
        sentryDSN: "https://key@example.com/1",
        appSyncConfig: {
          graphqlEndpoint:
            "https://example.appsync-api.eu-west-1.amazonaws.com/graphql",
          authToken: "test-token",
        },
      });

      const rendered = (render as jest.MockedFunction<typeof render>).mock
        .calls[0][0];
      if (
        !React.isValidElement<{
          children: React.ReactElement<{
            children: React.ReactElement<{
              apolloClient: ApolloClient<Record<string, unknown>>;
            }>;
          }>;
        }>(rendered)
      )
        throw new Error("Missing Pinboard tree");
      const cacheProvider = rendered.props.children;
      const app = cacheProvider.props.children;
      const client: ApolloClient<Record<string, unknown>> =
        app.props.apolloClient;
      const next = jest.fn();
      const error = jest.fn();
      const subscription = client
        .subscribe({ query: gqlOnMutateItem })
        .subscribe({
          next,
          error,
        });

      await flushPromises();
      expect(createWebSocket).toHaveBeenCalledTimes(1);
      const [firstSocket] = sockets;
      await handshakeAndSendData(firstSocket, "1");
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { onMutateItem: { id: "1" } },
        })
      );

      if (disconnect === "close") {
        firstSocket.onclose?.call(
          firstSocket,
          Object.assign(Object.create(null), { reason: "" })
        );
      } else {
        receive(firstSocket, { type: "ka" });
        jest.advanceTimersByTime(1000);
      }
      await flushPromises();

      jest.advanceTimersByTime(SubscriptionRetryLink.delayFor(0));
      await flushPromises();
      expect(createWebSocket).toHaveBeenCalledTimes(2);

      await handshakeAndSendData(sockets[1], "2");
      expect(next).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: { onMutateItem: { id: "2" } },
        })
      );
      expect(error).not.toHaveBeenCalled();

      subscription.unsubscribe();
    }
  );
});
