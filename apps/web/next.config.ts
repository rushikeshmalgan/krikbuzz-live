import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // A static export (apps/web/out) that the API server serves on its own origin, so one link has
  // the app, the API and the WebSocket. Vercel (which sets VERCEL=1 while building) keeps its
  // usual build: the mirror there stays exactly as it was.
  output: process.env.VERCEL ? undefined : 'export',
  // Production installs can omit the workspace's Vitest dependency.
  // The standalone typecheck still uses tsconfig.json and checks every test.
  typescript: {
    tsconfigPath: process.env.NODE_ENV === 'production' ? 'tsconfig.build.json' : 'tsconfig.json',
  },
  // Stop `next dev` from writing an AGENTS.md file into the project.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
