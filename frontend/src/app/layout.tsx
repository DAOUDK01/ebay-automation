import type { Metadata } from "next";
import { ConfirmHost } from "@/components/confirm";
import { PhoneProvider } from "@/components/phone/PhoneProvider";
import { Toaster } from "@/components/toast";
import "./globals.css";

export const metadata: Metadata = {
  title: "PartsBazar360 Hub",
  description: "eBay stores, stock, vendors, WhatsApp leads, CRM, calls and quotations in one place",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <PhoneProvider>{children}</PhoneProvider>
        <Toaster />
        <ConfirmHost />
      </body>
    </html>
  );
}
