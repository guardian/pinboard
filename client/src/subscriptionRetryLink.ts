import { ApolloLink, Observable, Operation, FetchResult } from "@apollo/client";

/**
 * Apollo Link that adds exponential backoff retry behavior to subscriptions.
 * When a subscription errors, it automatically retries with exponential backoff.
 */
export class SubscriptionRetryLink extends ApolloLink {
  private static readonly MAX_RETRIES = 5;
  private static readonly INITIAL_DELAY_MS = 300;
  private static readonly MAX_DELAY_MS = 10000;

  request(
    operation: Operation,
    forward: (operation: Operation) => Observable<FetchResult>
  ): Observable<FetchResult> {
    return new Observable((observer) => {
      let retryCount = 0;
      let isUnsubscribed = false;

      const makeRequest = () => {
        if (isUnsubscribed) return;

        const subscription = forward(operation).subscribe({
          next: (value) => {
            if (!isUnsubscribed) {
              retryCount = 0;
              observer.next(value);
            }
          },
          error: (error) => {
            if (isUnsubscribed) return;

            if (retryCount < SubscriptionRetryLink.MAX_RETRIES) {
              const baseDelay = SubscriptionRetryLink.INITIAL_DELAY_MS;
              const exponentialDelay = baseDelay * Math.pow(2, retryCount);
              const jitter =
                Math.random() * 0.1 * Math.min(exponentialDelay, SubscriptionRetryLink.MAX_DELAY_MS);
              const finalDelay = Math.min(exponentialDelay, SubscriptionRetryLink.MAX_DELAY_MS) + jitter;

              console.warn(
                `[Pinboard Subscription] ${operation.operationName} error on attempt ${retryCount + 1}/${SubscriptionRetryLink.MAX_RETRIES}, ` +
                `retrying in ${Math.round(finalDelay)}ms:`,
                error
              );

              retryCount++;
              setTimeout(() => {
                if (!isUnsubscribed) {
                  makeRequest();
                }
              }, finalDelay);
            } else {
              console.error(
                `[Pinboard Subscription] ${operation.operationName} failed after ${SubscriptionRetryLink.MAX_RETRIES} retries:`,
                error
              );
              observer.error(error);
            }
          },
          complete: () => {
            if (!isUnsubscribed) {
              observer.complete();
            }
          },
        });

        return () => {
          isUnsubscribed = true;
          subscription.unsubscribe();
        };
      };

      return makeRequest();
    });
  }
}
