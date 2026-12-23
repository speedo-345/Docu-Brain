import os
from dotenv import load_dotenv

load_dotenv()

class Config:

    MODEL_PROVIDER=os.getenv("MODEL_PROVIDER", "gemini")

    # ── Ollama (local) ──
    # WHY COMMENTED OUT AS DEFAULT:
    # Ollama requires manual installation + model download on every machine.
    # The llama3.2 (3B) model needs ~4-6 GB RAM, which causes std::bad_alloc
    # crashes during tree building on machines with ≤16 GB RAM.
    # Additionally, the 3B model produces mediocre answers for document QA.
    # SOLUTION: Switched default to Gemini API (cloud-hosted, zero local RAM).
    # TO USE OLLAMA: Set MODEL_PROVIDER=ollama in .env
    OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2") 

    # ── Gemini (cloud API — recommended) ──
    GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
    GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
    
    PINECONE_API_KEY= os.getenv("PINECONE_API_KEY")
    
    # ── Groq (cloud API) ──
    GROQ_API_KEY = os.getenv("GROQ_API_KEY")
    GROQ_MODEL = os.getenv("GROQ_MODEL", "llama3-8b-8192")
    PINECONE_INDEX_NAME = os.getenv("PINECONE_INDEX_NAME", "docubrain-index")

    # ── Neo4j Graph Database ──
    NEO4J_URI = os.getenv("NEO4J_URI")
    NEO4J_USERNAME = os.getenv("NEO4J_USERNAME", "neo4j")
    NEO4J_PASSWORD = os.getenv("NEO4J_PASSWORD")

    EMBEDDING_PROVIDER = os.getenv("EMBEDDING_PROVIDER", "local")
    EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "gemini-embedding-001" if EMBEDDING_PROVIDER == "gemini" else "all-MiniLM-L6-v2")
    EMBEDDING_DIMENSION = 768 if EMBEDDING_PROVIDER == "gemini" else 384
    LEXICAL_STORAGE = os.getenv("LEXICAL_STORAGE", "sqlite")
    MONGO_URI = os.getenv("MONGO_URI", "")
    # Conservative limits for the single-worker demo deployment.
    MAX_INDEXING_JOBS = 4  # One running job and up to three waiting jobs.
    MAX_PDF_BYTES = (4 if EMBEDDING_PROVIDER == "gemini" else 10) * 1024 * 1024
    MAX_PDF_PAGES = 200 if EMBEDDING_PROVIDER == "gemini" else 500
    MAX_PDF_TEXT_CHARS = 250_000 if EMBEDDING_PROVIDER == "gemini" else 1_000_000
    MAX_PDF_CHUNKS = 1_000 if EMBEDDING_PROVIDER == "gemini" else 4_000
    EMBEDDING_GROUP_SIZE = 128
    EMBEDDING_BATCH_SIZE = 32
    
    CHUNK_SIZE = 1500
    CHUNK_OVERLAP = 300

    # Keep only excerpts above this raw similarity score.
    RELEVANCE_THRESHOLD = 0.15
    LEXICAL_DB_PATH = os.getenv("LEXICAL_DB_PATH", ".cache/lexical.sqlite3")
    RAG_HYBRID_ENABLED = os.getenv("RAG_HYBRID_ENABLED", "true").lower() == "true"
    RAG_DECOMPOSITION_ENABLED = os.getenv("RAG_DECOMPOSITION_ENABLED", "true").lower() == "true"

    DOCLING_EXPORT_TYPE="markdown"

# Create a single instance to import elsewhere
config = Config()
