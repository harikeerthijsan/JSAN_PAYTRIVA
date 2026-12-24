import type { Metadata } from "next";
import "./globals.css";
import { Toaster } from "@/components/toast";

export const metadata: Metadata = {
  title: {
    default: "PAYTRIVA | JSAN Consulting",
    template: "%s | PAYTRIVA",
  },
  description: "JSAN Consulting's enterprise financial control platform.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        {children}
        <Toaster />
      </body>
    </html>
  );
}
