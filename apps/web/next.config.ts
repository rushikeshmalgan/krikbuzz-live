import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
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
