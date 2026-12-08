## `grid-bridge-lambda`

This exists to interact with [`grid`](https://github.com/guardian/grid) (`media-api` specifically), authenticating using an API key (retrieved from AWS Param Store).

When displaying `grid-search` type payloads in the pinboard UI (used for collections, labels and other searches) we need to fetch the latest thumbnails and image counts, which requires an API call. This lambda is configured as a 'data source' in AppSync with an associated resolver, and is called by the pinboard client to fetch this data (building a grid API call from the simple params and transforming the response into the simplest shape expected by the pinboard client).

### Updating the api key

See https://github.com/guardian/grid/blob/main/docs/03-apis/01-authentication.md#creating-a-key-v2 for the docs on how to generate a new grid API key.

Pinboard CODE needs a key for Grid TEST and Pinboard PROD needs a key for Grid PROD. The key options for the script are below (the default options do not need to be specified in the command)

| option | value    | is default |
| ------ | -------- | ---------- |
| name   | pinboard | no         |
| type   | machine  | no         |
| tier   | readonly | yes        |
| expiry | none     | yes        |

The script will upload the new key to the media-service account and output its value to the terminal. Copy the value and update the parameter in the workflow parameter store. The names of the parameters for CODE AND PROD are:

- `/pinboard/grid/CODE/apiKey`
- `/pinboard/grid/PROD/apiKey`
