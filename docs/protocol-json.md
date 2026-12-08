\### 1. message (sent by a client, forwarded by the server to the receiver)



```json

{

&#x20; "type": "message",

&#x20; "id": "youssef-1733500000000-1",

&#x20; "from": "youssef",

&#x20; "to": "jana",

&#x20; "text": "hello",

&#x20; "time": 1733500000000

}

```



| Field | Type | Meaning |

|---|---|---|

| type | string | always "message" |

| id | string | unique ID made by the sender: username-timestamp-counter |

| from | string | sender username |

| to | string | receiver username |

| text | string | message body, any characters, kept exactly as typed, not empty |

| time | number | send time in milliseconds since 1970 |



\### 2. ack (acknowledgement)



```json

{ "type": "ack", "id": "youssef-1733500000000-1", "status": "received" }

```



| Field | Type | Meaning |

|---|---|---|

| type | string | always "ack" |

| id | string | ID of the message being acknowledged |

| status | string | "received" (server has it) or "delivered" (receiver has it) |



\### 3. error



```json

{ "type": "error", "id": "youssef-1733500000000-1", "reason": "missing field: to" }

```



| Field | Type | Meaning |

|---|---|---|

| type | string | always "error" |

| id | string | ID of the rejected message |

| reason | string | why it was rejected |

