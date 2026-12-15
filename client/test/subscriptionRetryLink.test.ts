import {
  ApolloLink,
  Observable,
  FetchResult,
  execute,
  gql,
} from "@apollo/client";
import {
  addSubscriptionReconnectListener,
  SubscriptionRetryLink,
} from "../src/subscriptionRetryLink";

const query = gql`
  subscription OnTest {
    onTest
  }
`;

const mutation = gql`
  mutation DoTest {
    doTest
  }
`;

type Attempt = {
  observer: ZenObserver;
  unsubscribe: jest.Mock;
};
type ZenObserver = {
  next: (value: FetchResult) => void;
  error: (error: unknown) => void;
  complete: () => void;
};

function setup(document = query) {
  const attempts: Attempt[] = [];
  const forwardedContexts: Record<string, unknown>[] = [];
  const terminal = new ApolloLink((operation) => {
    forwardedContexts.push(operation.getContext());
    return new Observable<FetchResult>((observer) => {
      const unsubscribe = jest.fn();
      attempts.push({ observer, unsubscribe });
      return unsubscribe;
    });
  });
  const link = ApolloLink.from([new SubscriptionRetryLink(), terminal]);
  const next = jest.fn();
  const error = jest.fn();
  const complete = jest.fn();
  const subscription = execute(link, { query: document }).subscribe({
    next,
    error,
    complete,
  });
  return {
    attempts,
    forwardedContexts,
    next,
    error,
    complete,
    subscription,
  };
}

describe("SubscriptionRetryLink", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, "random").mockReturnValue(0);
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("unsubscribes the retried attempt when the consumer unsubscribes", () => {
    const { attempts, subscription } = setup();

    attempts[0].observer.error(new Error("disconnected"));
    jest.advanceTimersByTime(300);
    expect(attempts).toHaveLength(2);

    subscription.unsubscribe();
    expect(attempts[1].unsubscribe).toHaveBeenCalled();
  });

  it("cancels a pending retry when the consumer unsubscribes", () => {
    const { attempts, subscription } = setup();

    attempts[0].observer.error(new Error("disconnected"));
    subscription.unsubscribe();
    jest.runAllTimers();

    expect(attempts).toHaveLength(1);
  });

  it("does not complete the outer subscription when an attempt errors", () => {
    const { attempts, complete } = setup();

    attempts[0].observer.error(new Error("disconnected"));
    attempts[0].observer.complete();

    expect(complete).not.toHaveBeenCalled();
    jest.advanceTimersByTime(SubscriptionRetryLink.INITIAL_DELAY_MS);
    expect(attempts).toHaveLength(2);
  });

  it("does not retry authentication failures", () => {
    const { attempts, error } = setup();

    attempts[0].observer.error({
      statusCode: 403,
      message: "UnauthorizedException",
    });
    jest.runAllTimers();

    expect(attempts).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("resets the retry budget after a stable quiet connection", () => {
    const { attempts, error } = setup();

    for (let i = 0; i < SubscriptionRetryLink.MAX_RETRIES + 1; i++) {
      jest.advanceTimersByTime(SubscriptionRetryLink.STABLE_CONNECTION_MS);
      attempts[i].observer.error(new Error("disconnected"));
      jest.advanceTimersByTime(SubscriptionRetryLink.delayFor(0));
    }

    expect(attempts).toHaveLength(SubscriptionRetryLink.MAX_RETRIES + 2);
    expect(error).not.toHaveBeenCalled();
  });

  it("notifies listeners when retrying a subscription", () => {
    const { attempts, forwardedContexts, next, subscription } = setup();
    const listener = jest.fn();
    const unsubscribe = addSubscriptionReconnectListener(listener);

    attempts[0].observer.error(new Error("disconnected"));
    jest.advanceTimersByTime(SubscriptionRetryLink.INITIAL_DELAY_MS);

    expect(listener).not.toHaveBeenCalled();
    expect(forwardedContexts[1].controlMessages).toEqual({
      "@@controlEvents": true,
    });
    expect(attempts[1].observer.next).toBeDefined();
    attempts[1].observer.next({
      extensions: { controlMsgType: "CONNECTED" },
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();

    unsubscribe();
    subscription.unsubscribe();
  });

  it("caps the backoff delay at MAX_DELAY_MS", () => {
    const delays = Array.from(
      { length: SubscriptionRetryLink.MAX_RETRIES },
      (_, i) => SubscriptionRetryLink.delayFor(i)
    );

    expect(delays[0]).toBe(SubscriptionRetryLink.INITIAL_DELAY_MS);
    expect(Math.max(...delays)).toBe(SubscriptionRetryLink.MAX_DELAY_MS);
  });

  it("does not retry failed mutations", () => {
    const { attempts, error } = setup(mutation);

    attempts[0].observer.error(new Error("network"));
    jest.runAllTimers();

    expect(attempts).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("errors to the consumer once retries are exhausted", () => {
    const { attempts, error } = setup();

    for (let i = 0; i < SubscriptionRetryLink.MAX_RETRIES; i++) {
      attempts[i].observer.error(new Error("disconnected"));
      jest.runOnlyPendingTimers();
    }
    expect(error).not.toHaveBeenCalled();

    attempts[SubscriptionRetryLink.MAX_RETRIES].observer.error(
      new Error("still down")
    );
    expect(error).toHaveBeenCalledTimes(1);
  });
});
