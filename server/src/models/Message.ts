import mongoose, { Document, Model, Schema, Types } from 'mongoose';

export interface MessageChart {
    chart_type: 'bar' | 'pie' | 'line';
    title: string;
    labels: string[];
    datasets: { label: string; data: number[] }[];
}

export interface MessageDebate {
    advocate: string;
    critic: string;
    verdict: string;
}

export interface CitationVerification {
    status: 'supported' | 'partial' | 'unsupported' | 'unavailable';
    issues: string[];
}

export interface IMessage extends Document {
    documentId: Types.ObjectId; 
    role: "user" | "assistant";
    content: string; 
    turnId?: string;
    chart?: MessageChart;
    debate?: MessageDebate;
    citationVerification?: CitationVerification;
    sources: {
        pageNumber: number;
        textSnippet: string;
        score: number;
        filename?: string | null;
        documentId?: string;
        documentTitle?: string;
        citationId?: string;
        cited?: boolean;
    }[];
    createdAt: Date;
    updatedAt: Date;
}

const DatasetSchema = new Schema<MessageChart['datasets'][number]>({
    label: { type: String, required: true },
    data: [Number]
}, { _id: false });

const ChartSchema = new Schema<MessageChart>({
    chart_type: { type: String, enum: ['bar', 'pie', 'line'], required: true },
    title: { type: String, required: true },
    labels: [String],
    datasets: [DatasetSchema]
}, { _id: false });

const DebateSchema = new Schema<MessageDebate>({
    advocate: { type: String, required: true },
    critic: { type: String, required: true },
    verdict: { type: String, required: true }
}, { _id: false });

const MessageSchema = new Schema<IMessage>({
    documentId: {
        type: Schema.Types.ObjectId,
        required: true,
        ref: 'Document',
        index: true
    },
    role: {
        type: String,
        enum: ['user', 'assistant'],
        required: true
    },
    content: {
        type: String,
        required: true
    },
    turnId: String,
    chart: ChartSchema,
    debate: DebateSchema,
    citationVerification: new Schema<CitationVerification>({
        status: { type: String, enum: ['supported', 'partial', 'unsupported', 'unavailable'], required: true },
        issues: [String]
    }, { _id: false }),
    sources: [
        {
            pageNumber: Number,
            textSnippet: String,
            score: Number,
            filename: String,
            documentId: String,
            documentTitle: String,
            citationId: String,
            cited: Boolean
        }
    ]
}, { timestamps: true });

// Match history pagination and retry lookups without sorting an entire conversation.
// Keep these non-unique so existing databases with legacy turns can migrate safely.
MessageSchema.index({ documentId: 1, createdAt: -1, _id: -1 });
MessageSchema.index({ documentId: 1, turnId: 1, role: 1, createdAt: 1, _id: 1 });

const Message: Model<IMessage> = mongoose.models.Message || mongoose.model<IMessage>('Message', MessageSchema);

export default Message;
