import { getSecretValue } from "../../shared/awsIntegration";
import { MAX_PINBOARDS_TO_DISPLAY } from "../../shared/constants";
import { getEnvironmentVariableOrThrow } from "../../shared/environmentVariables";
import type { PinboardData } from "../../shared/graphql/extraTypes";
import { createHmacClient, type HmacClient } from "../../shared/hmacClient";

const WORKFLOW_DATASTORE_API_URL = `http://${getEnvironmentVariableOrThrow(
  "workflowDnsName"
)}/api`;

const fields = [
  "id",
  "title",
  "composerId",
  "headline",
  "trashed",
  "path",
].join(",");

interface StubsResponseBody {
  data: {
    content: { [status: string]: PinboardData[] };
  };
}

interface Arguments {
  composerId?: string;
  ids?: string[];
  searchText?: string;
  paths?: string[];
}

const hmacSecretPromise: Promise<string> = getSecretValue(
  "workflow/datastore/hmacSecret"
);

exports.handler = async (event: { arguments?: Arguments }) => {
  const hmacSecret = await hmacSecretPromise;
  const hmacClient = createHmacClient(hmacSecret);

  if (event.arguments?.composerId) {
    return await getPinboardById(
      hmacClient,
      "content"
    )(event.arguments.composerId);
  }
  if (event.arguments?.ids) {
    // TODO do this in single call using new endpoint added in https://github.com/guardian/workflow/pull/1119
    return await Promise.all(
      event.arguments.ids
        .map(parseFloat) // workflow IDs are Longs
        .map(getPinboardById(hmacClient, "stubs"))
    );
  }

  if (event.arguments?.paths !== undefined) {
    return await getPinboardsByPaths(hmacClient, event.arguments?.paths);
  }
  if (event.arguments?.searchText !== undefined) {
    return await getAllPinboards(hmacClient, event.arguments?.searchText);
  }
  return [
    ...(await getAllPinboardIds(hmacClient, { isTrashed: false })),
    ...(await getAllPinboardIds(hmacClient, { isTrashed: true })),
  ];
};

const getPinboardById =
  (hmacClient: HmacClient, apiBase: "content" | "stubs") =>
  async (id: string | number) => {
    const contentResponse = await hmacClient.hmacGet({
      url: `${WORKFLOW_DATASTORE_API_URL}/${apiBase}/${id}`,
    });
    if (contentResponse.status === 404) {
      return {
        id,
        isNotFound: true,
      };
    }
    if (!contentResponse.ok) {
      throw Error(`${contentResponse.status} ${await contentResponse.text()}`);
    }
    const data = (
      (await contentResponse.json()) as {
        data: {
          externalData: {
            status: string;
          };
          // there are other fields, but they're just being forwarded on
        };
      }
    ).data;
    if (!data) {
      return {
        id,
        isNotFound: true,
      };
    }
    return { ...data.externalData, ...data };
  };

const getPinboardsByPaths = async (hmacClient: HmacClient, paths: string[]) => {
  const stubsResponse = await hmacClient.hmacPost({
    url: `${WORKFLOW_DATASTORE_API_URL}/stubsByPath?fieldFilter=${fields}`,
    data: paths,
  });

  if (!stubsResponse.ok) {
    throw Error(`${stubsResponse.status} ${await stubsResponse.text()}`);
  }

  const stubsResponseBody = (await stubsResponse.json()) as StubsResponseBody;

  return Object.values(stubsResponseBody.data.content).flat();
};

const getAllPinboardIds = async (
  hmacClient: HmacClient,
  { isTrashed }: { isTrashed: boolean }
) => {
  const stubsResponse = await hmacClient.hmacGet({
    url: `${WORKFLOW_DATASTORE_API_URL}/stubs?fieldFilter=id&trashed=${isTrashed}`,
  });

  if (!stubsResponse.ok) {
    throw Error(`${stubsResponse.status} ${await stubsResponse.text()}`);
  }

  const stubsResponseBody = (await stubsResponse.json()) as StubsResponseBody;

  return Object.values(stubsResponseBody.data.content)
    .flat()
    .map((_) => _.id);
};

const getAllPinboards = async (hmacClient: HmacClient, searchText?: string) => {
  const searchQueryParamClause = searchText
    ? `&text=${encodeURI(searchText)}`
    : "";

  const stubsResponse = await hmacClient.hmacGet({
    url: `${WORKFLOW_DATASTORE_API_URL}/stubs?fieldFilter=${fields}&limit=${
      MAX_PINBOARDS_TO_DISPLAY + 1
    }${searchQueryParamClause}`,
  });

  if (!stubsResponse.ok) {
    throw Error(`${stubsResponse.status} ${await stubsResponse.text()}`);
  }

  const stubsResponseBody = (await stubsResponse.json()) as StubsResponseBody;

  return Object.entries(stubsResponseBody.data.content).reduce(
    (accumulator, [status, stubs]) => [
      ...accumulator,
      ...stubs.map((stub) => ({ ...stub, status })),
    ],
    [] as PinboardData[]
  );
};
