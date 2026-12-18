import type { NextConfig } from "next";
const config: NextConfig = {
  transpilePackages: ["@hellborn/shared", "@hellborn/database"],
  serverExternalPackages: ["@prisma/client"],
  poweredByHeader: false,
};
export default config;
