# Shop

The shop monorepo holds the API and the web storefront.

## Getting started

Install dependencies with `npm install`.

Run the API with `npm start --workspace api`.

Run the storefront with `npm run dev --workspace web`.

## Layout

- `packages/api` is the HTTP API.
- `packages/web` is the storefront.
- `tools/legacy` is the old order importer.

## Testing

Run `npm test`.

## Deployment

The API is deployed as a container image built from `packages/api/Dockerfile`.

## Support

Ask in the shop channel.
