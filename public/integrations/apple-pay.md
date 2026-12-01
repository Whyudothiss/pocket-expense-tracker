# Apple Pay intake contract

The Wallet integration receives card-tap automation events through `POST /api/ingest`. It is not a universal feed of online purchases, recurring charges or refunds. One-time configuration lives on the owner's iPhone; the web app needs no native App Store distribution.

## Request

The source credential is bound to a configured card and sent through the `Authorization: Bearer <token>` header. It cannot read expenses. A request contains:

```json
{
  "version": 1,
  "source": "apple_pay",
  "eventId": "stable-per-payment-uuid",
  "amount": "12.34",
  "currency": "SGD",
  "merchant": "Merchant from Wallet",
  "occurredAt": "2026-11-28T12:30:00+08:00",
  "kind": "purchase"
}
```

Amount is a positive decimal string without a symbol or grouping separator, using currency-appropriate precision. Currency is an explicit ISO code. A dollar symbol alone cannot distinguish SGD, USD, AUD or other currencies. Wallet's Amount value and its Currency Amount / Currency Code conversion are separate from the merchant value. Actual field extraction requires device validation.

If Wallet converts Amount to text such as `$12.34`, replacing the literal `$` with an empty string is appropriate before sending `amount: "12.34"`. Keep the original currency-bearing value for the separate Currency Code extraction and send that ISO code as `currency`. Removing a symbol does not establish which currency was used. Check that the final amount contains only decimal text; do not send a Boolean or a JSON number.

The event identifier and payload remain unchanged across retries. Ownership comes from the credential, never a client-supplied owner ID. An explicit real refund event can use `kind: refund`; no automatic refund trigger is assumed.

## Delivery

HTTP 201 acknowledges durable intake. An exact retry returns HTTP 200. Outcomes `parsed`, `review` and `excluded` all acknowledge receipt; only parsed creates or matches a candidate transaction. HTTP 409 indicates the event ID was reused with different data. HTTP 503 requests an automatic retry of the unchanged event.

A device-side outbox can retain the event before transmission and delete it after acknowledgement. It must keep credentials outside event files and retry independently after network failures. A server acknowledgement cannot recover an event that the phone never generated or retained.

## Verification

Editor configuration and synthetic requests do not verify a route. Verification requires a real iPhone event, including merchant, amount, ISO currency and timing, with the app closed and the phone locked. Merchant filters can restrict which payments trigger an automation; unfiltered coverage and offline recovery need separate tests. Availability and latency depend on iOS, the card issuer and network state.
