import {
  ApolloLink,
  Observable,
  Operation,
  FetchResult,
  ObservableSubscription,
} from "@apollo/client";
import { getMainDefinition } from "@apollo/client/utilities";

type ReconnectListener = () => void;

const APPSYNC_CONTROL_EVENTS_KEY = "@@controlEvents";
const reconnectListeners = new Set<ReconnectListener>();

export const addSubscriptionReconnectListener = (
  listener: ReconnectListener
): (() => void) => {
  reconnectListeners.add(listener);
  return () => reconnectListeners.delete(listener);
};

const notifySubscriptionReconnect = () => {
  reconnectListeners.forEach((listener) => listener());
};

const isAuthenticationError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const errorRecord = error as {
    status?: number;
    statusCode?: number;
    message?: string;
    errors?: Array<{
      errorType?: string;
      message?: string;
      extensions?: { code?: string };
    }>;
    graphQLErrors?: Array<{
      errorType?: string;
      message?: string;
      extensions?: { code?: string };
    }>;
  };
  const errors = [
    ...(errorRecord.errors || []),
    ...(errorRecord.graphQLErrors || []),
  ];
  return (
    [401, 403].includes(errorRecord.statusCode || errorRecord.status || 0) ||
    [errorRecord.message, ...errors.map(({ message }) => message)].some(
      (message) => message?.includes("UnauthorizedException")
    ) ||
    errors.some(
      ({ errorType, extensions }) =>
        errorType === "UnauthorizedException" ||
        extensions?.code === "UNAUTHENTICATED"
    )
  );
};

const isSubscription = (operation: Operation) => {
  const definition = getMainDefinition(operation.query);
  return (
    definition.kind === "OperationDefinition" &&
    definition.operation === "subscription"
  );
};

/**
 * Apollo Link that adds exponential backoff retry behavior to subscriptions.
 * When a subscription errors, it automatically retries with exponential backoff.
 * Queries and mutations are forwarded untouched.
 */
export class SubscriptionRetryLink extends ApolloLink {
  // Delays: 0.3s, 0.6s, 1.2s, 2.4s, 4.8s, 9.6s, then capped at 10s (~39s total)
  static readonly MAX_RETRIES = 8;
  static readonly INITIAL_DELAY_MS = 300;
  static readonly MAX_DELAY_MS = 10000;
  static readonly STABLE_CONNECTION_MS = 30000;
  static readonly JITTER_RATIO = 0.1;

  static delayFor(retryCount: number): number {
    const cappedDelay = Math.min(
      SubscriptionRetryLink.INITIAL_DELAY_MS * Math.pow(2, retryCount),
      SubscriptionRetryLink.MAX_DELAY_MS
    );
    return (
      cappedDelay +
      Math.random() * SubscriptionRetryLink.JITTER_RATIO * cappedDelay
    );
  }

  request(
    operation: Operation,
    forward: (operation: Operation) => Observable<FetchResult>
  ): Observable<FetchResult> {
    // Queries/mutations pass straight through: mutations aren't safe to replay
    if (!isSubscription(operation)) return forward(operation);

    return new Observable((observer) => {
      let retryCount = 0;
      let isUnsubscribed = false;
      // Shared across retries so teardown always reaches the latest attempt
      let currentSubscription: ObservableSubscription | undefined;
      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      let stabilityTimer: ReturnType<typeof setTimeout> | undefined;
      let retryPending = false;
      let isReconnectAttempt = false;

      const makeRequest = () => {
        retryTimer = undefined;
        if (isUnsubscribed) return;
        isReconnectAttempt = retryCount > 0;
        const context = operation.getContext();
        operation.setContext({
          ...context,
          controlMessages: {
            ...context.controlMessages,
            [APPSYNC_CONTROL_EVENTS_KEY]: true,
          },
        });
        retryPending = false;
        stabilityTimer = setTimeout(() => {
          retryCount = 0;
          stabilityTimer = undefined;
        }, SubscriptionRetryLink.STABLE_CONNECTION_MS);

        currentSubscription = forward(operation).subscribe({
          next: (value) => {
            if (isUnsubscribed) return;
            if (value.extensions?.controlMsgType === "CONNECTED") {
              if (isReconnectAttempt) {
                isReconnectAttempt = false;
                retryCount = 0;
                notifySubscriptionReconnect();
              }
              return;
            }
            retryCount = 0;
            observer.next(value);
          },
          error: (error) => {
            if (isUnsubscribed) return;
            if (stabilityTimer !== undefined) clearTimeout(stabilityTimer);
            stabilityTimer = undefined;

            if (isAuthenticationError(error)) {
              observer.error(error);
              return;
            }

            if (retryCount >= SubscriptionRetryLink.MAX_RETRIES) {
              console.error(
                `[Pinboard Subscription] ${operation.operationName} failed after ${SubscriptionRetryLink.MAX_RETRIES} retries:`,
                error
              );
              observer.error(error);
              return;
            }

            const delay = SubscriptionRetryLink.delayFor(retryCount);
            retryCount++;
            retryPending = true;
            console.warn(
              `[Pinboard Subscription] ${operation.operationName} error, retry ${retryCount}/${SubscriptionRetryLink.MAX_RETRIES} ` +
                `in ${Math.round(delay)}ms:`,
              error
            );
            retryTimer = setTimeout(makeRequest, delay);
          },
          complete: () => {
            if (!isUnsubscribed && !retryPending) {
              if (stabilityTimer !== undefined) clearTimeout(stabilityTimer);
              observer.complete();
            }
          },
        });
      };

      makeRequest();

      return () => {
        isUnsubscribed = true;
        if (retryTimer !== undefined) clearTimeout(retryTimer);
        if (stabilityTimer !== undefined) clearTimeout(stabilityTimer);
        currentSubscription?.unsubscribe();
      };
    });
  }
}
