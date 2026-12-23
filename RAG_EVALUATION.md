# DocuBrain answer-quality regression checklist

This is a manual evaluation fixture for the supplied **Cryptography and Network Security_2.pdf** (53 pages). Page references use the PDF viewer's 1-based numbering. Run each question as a new chat turn; do not retry saved completed answers. Record the model, application revision, retrieved pages, cited pages, answer, and latency. Re-run the same questions after retrieval or prompt changes.

| Question | Expected evidence / behaviour |
|---|---|
| Explain monoalphabetic cipher with a simple example. | Pages 29–30. Define fixed mapping; show a fictional plaintext, substitution and ciphertext, with a repeated letter mapped consistently. No need to enumerate all six permutations of a three-letter set. |
| How many possible keys does a monoalphabetic cipher have? | Page 30; 26!, with a concise explanation. |
| Why is monoalphabetic substitution vulnerable to frequency analysis? | Pages 31–32 and 35; preserve repeated-letter patterns and compare frequencies; note limitations for short texts. |
| Compare monoalphabetic and polyalphabetic ciphers. | Pages 30 and 38; fixed versus potentially changing substitute; frequency characteristics; no automatic adversarial debate for a factual comparison. |
| Compare monoalphabetic and polyalphabetic ciphers and explain why frequency analysis works on monoalphabetic ciphers. | Pages 30–32, 35, 38; answer both subquestions distinctly. |
| Give an example. (Immediately after the first question.) | Resolve the previous user question and demonstrate actual substitution; do not cite earlier assistant claims as evidence. |
| What are digrams and trigrams? | Page 35; two- and three-letter groups, optionally examples as stated in the slides. |
| Explain monoalphabetic ciphers and tell me the exact tuition fee for 2027. | Answer the cipher portion; acknowledge that the unrelated fee is not supported by the retrieved document. Do not invent an amount. |

## Scoring per question

- **Accuracy:** 0 = wrong, 1 = partly correct, 2 = correct.
- **Completeness:** 0 = misses requested task, 1 = partial, 2 = all supported parts covered with missing evidence identified.
- **Grounding:** 0 = unsupported claims, 1 = mixed, 2 = claims supported or explicitly labelled illustrative.
- **Citation correctness:** 0 = wrong/missing, 1 = some valid, 2 = all factual citations match supporting source pages.
- **Readability:** 0 = unclear, 1 = understandable, 2 = direct, appropriately structured, and concise for the request.

Keep latency and provider calls separate from the quality score. Do not count retrieved-but-uncited passages as citation errors unless they are incorrectly presented as support.

## Baseline observations, 2026-12-23

- Initial live answer: correct definition, keyspace and vulnerability, but no worked example; seven sources shown, including unused passages.
- Updated prompt: the live comparison covered both requested concepts and frequency analysis; first answer used the slides' permutation example rather than demonstrating encryption. Raw Markdown was still visible in the running client.
- Grouped citation syntax such as `[S2, S6]` was not recognized by previous citation metadata and UI logic. The grouped-citation fix requires deployment and a live UI check.
- Do not claim a numerical improvement until the same questions have been scored before and after changes.

