export const notificationTemplateKeys = [
  "request_submitted",
  "approval_request",
  "approval_reminder",
  "clarification",
  "approval_confirmation",
  "rejection",
  "payment_confirmation",
  "ap_update",
  "security_alert",
  "change_alert",
] as const;

// Alerts that are not about a single payment request leave out the request details.
const generalAlertKeys: readonly string[] = ["security_alert", "change_alert"];

export const defaultNotificationTemplates = notificationTemplateKeys.map((key) => generalAlertKeys.includes(key)
  ? {
      key,
      subject: "PAYTRIVA · {{title}}",
      body: "{{message}}\n\nDate/time ({{timeZone}}): {{actionDateTime}}\n\nOpen PAYTRIVA: {{href}}",
    }
  : {
      key,
      subject: "PAYTRIVA · {{title}} · {{transactionId}}",
      body: "{{message}}\n\nVendor: {{vendorName}}\nInvoice: {{invoiceNumber}}\nProject: {{projectName}}\nAction date/time ({{timeZone}}): {{actionDateTime}}\n\nOpen PAYTRIVA: {{href}}",
    });