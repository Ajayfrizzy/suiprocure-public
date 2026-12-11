import type { NextConfig } from 'next';
import {resolve} from 'node:path';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: resolve(process.cwd(), '../..'),
  async rewrites() { return [{source:"/health/ready",destination:"http://127.0.0.1:4000/health/ready"},{source:"/v1/verification",destination:"http://127.0.0.1:4000/v1/verification"},{source:"/v1/auth/:path*", destination:"http://127.0.0.1:4000/v1/auth/:path*"}]; },
  output: 'standalone',
  transpilePackages: ['@suiprocure/contracts'],
};

export default nextConfig;
