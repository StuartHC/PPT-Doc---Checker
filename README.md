# Premier Pet Travel export check

Internal tool for checking a government export health certificate against the pet passport, CVS, air waybill and import permit.

Staff create a check, type the key details from the passport, then photograph the certificate collected from CEXGAN. By default the app reads the certificate and Anexo C and compares those values with the typed details, the certificate itself, and the destination rules. Passport, CVS, permit and air waybill uploads stay optional for the record, and are read only when staff tick Also read the other papers. A green light is given only when every required value was read confidently and matches.

## Local run

```bash
npm install
npm test
npm run dev
```

Document reading uses the Grok Responses API at `https://api.grok.com/v1/responses`. The default model is `grok-4.7`. Set `XAI_MODEL` to use another vision model. The published app needs the secret `XAI_API_KEY` (a key from the Grok API console, with credit). `GROK_API_KEY` is accepted as the same key. The comparison rules do not call the model.

Air waybills and import permits are read from the text layer when every needed field is present. If a field is missing, that page is read again with the vision model and the missing values are filled from that reading. Passports, CVS forms and export certificates always use the vision model.

Checks and uploaded files are stored in Postgres on Grok Build hosting. The app declares that database in `cursor-app.json`. Local preview uses a file database instead.

Do not put client documents in this repository.

The app currently shows a testing notice in English and Spanish. Remove that notice only after live testing is finished.
