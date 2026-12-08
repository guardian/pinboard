import {
  ApolloLink,
  Observable,
  Operation,
  FetchResult,
  ObservableSubscription,
} from "@apollo/client";
import { getMainDefinition } from "@apollo/client/utilities";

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

      const makeRequest = () => {
        retryTimer = undefined;
        if (isUnsubscribed) return;

        currentSubscription = forward(operation).subscribe({
          next: (value) => {
            if (isUnsubscribed) return;
            retryCount = 0;
            observer.next(value);
          },
          error: (error) => {
            if (isUnsubscribed) return;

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
            console.warn(
              `[Pinboard Subscription] ${operation.operationName} error, retry ${retryCount}/${SubscriptionRetryLink.MAX_RETRIES} ` +
                `in ${Math.round(delay)}ms:`,
              error
            );
            retryTimer = setTimeout(makeRequest, delay);
          },
          complete: () => {
            if (!isUnsubscribed) observer.complete();
          },
        });
      };

      makeRequest();

      return () => {
        isUnsubscribed = true;
        if (retryTimer !== undefined) clearTimeout(retryTimer);
        currentSubscription?.unsubscribe();
      };
    });
  }
}
