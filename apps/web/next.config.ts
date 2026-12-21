import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Stop `next dev` from writing an AGENTS.md file into the project.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
