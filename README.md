This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Generation endpoint security

The generation endpoint accepts request bodies up to 8 KiB and website URLs up to
2048 characters. It allows five requests per client IP per minute.

In development, the rate limiter is process-local memory and resets when the
server restarts. It is not safe for production or multiple application
instances. Production requests use Upstash Redis REST; configure
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in the deployment
environment. Generation fails closed with HTTP 503 if distributed rate limiting
is unavailable or not configured.

The client IP is read from `x-real-ip`. Only deploy behind a trusted proxy that
overwrites this header; otherwise clients may spoof their rate-limit identity.
The website extractor resolves and validates public IP addresses, pins the
connection to a validated address, verifies HTTPS certificates against the
original hostname, and repeats validation for each redirect.
